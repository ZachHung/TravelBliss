import { randomUUID } from 'crypto';
import { Redis } from 'ioredis';
import { JwtPayload, sign, verify } from 'jsonwebtoken';
import { env } from '@/config/env';
import logger from '@/config/logger';
import TOKEN from '@/core/container/types.container';
import { LIMITS, RateLimiter } from '@/modules/rate-limit/rate-limiter';
import { UserNotFoundException } from '@/modules/user/user.exception';
import { UserService } from '@/modules/user/user.service';
import { Inject, Injectable } from '@/types/inversify';
import { type RefreshCookie } from './refresh-cookie';
import { InvalidCookiesException, InvalidTokenException } from './session.exception';
import { AuthContext, UserTokens } from './session.type';

const REDIS_KEY = {
  BLACK_LIST: 'blacklist:',
  REFRESH_TOKEN: 'refreshToken:',
  // Unix seconds: tokens of this user issued before it are revoked (see endOtherSessions)
  VALID_FROM: 'sessionsValidFrom:',
} as const;

const refreshKey = (userId: string, token: string): string =>
  `${REDIS_KEY.REFRESH_TOKEN}${userId}:${token}`;

// authTime: when the user actually signed in (OpenID Connect's auth_time), carried through every rotation
type TokenClaims = { userId: string; token: string; iat: number; exp: number; authTime: number };

const nowInSeconds = () => Math.floor(Date.now() / 1000);

const verifyToken = (token: string, secret: string): TokenClaims | undefined => {
  if (!token) {
    return;
  }
  try {
    const claims = verify(token, secret) as Required<JwtPayload> & {
      userId: string;
      auth_time?: number;
    };
    const { userId, iat, exp } = claims;
    // Tokens issued before auth_time existed count from their own issue time
    return { userId, iat, exp, token, authTime: claims.auth_time ?? iat };
  } catch {
    // Invalid or expired token: treat as unauthenticated
  }
};

/**
 * Everything about who is signed in: access and refresh tokens, refresh rotation with reuse detection, and the
 * access-token blacklist. Callers never see JWTs or Redis keys. The refresh token travels in a RefreshCookie, which
 * the caller hands in: this service decides what it holds and when it expires, never how it is sent.
 */
@Injectable()
export class SessionService {
  constructor(
    @Inject(UserService) private readonly users: UserService,
    @Inject(TOKEN.Store.Redis) private readonly store: Redis,
    @Inject(RateLimiter) private readonly limiter: RateLimiter
  ) {}

  /**
   * The signed-in user behind an `Authorization: Bearer` header, or undefined for a guest. The one place that
   * decides who is signed in: the user is loaded here once per request, and everything else reads the context.
   */
  public async authenticate(authorization?: string): Promise<AuthContext | undefined> {
    if (!authorization?.startsWith('Bearer ')) {
      return;
    }
    const auth = verifyToken(authorization.slice(7), env().API_SECRET_JWT);
    if (!auth) {
      return;
    }
    // One round trip for both revocation checks: signed out (blacklist) or every session ended (valid-from)
    const [blacklisted, validFrom] = await this.store.mget(
      REDIS_KEY.BLACK_LIST + auth.token,
      REDIS_KEY.VALID_FROM + auth.userId
    );
    if (blacklisted || auth.iat < Number(validFrom ?? 0)) {
      return;
    }
    // A deleted user's token makes a guest; any other failure (e.g. the database is down) propagates
    const user = await this.users.findById(auth.userId).catch((error: unknown) => {
      if (error instanceof UserNotFoundException) {
        return undefined;
      }
      throw error;
    });
    return user && { user, token: auth.token, exp: auth.exp };
  }

  public async start(
    userId: string,
    { remember }: { remember: boolean },
    cookie: RefreshCookie
  ): Promise<UserTokens> {
    const { accessToken, refreshToken } = this.createTokens(userId);

    /*
      Best approach is to use a hash to save refresh token: https://redis.io/docs/latest/develop/data-types/hashes/,
      but unfortunately ioredis don't support HEXPIRE yet and we need it to set an expiration on a field in the hash.
      The next best approach is to store on on keys with format refreshToken:userId:Token
    */
    if (remember) {
      await this.storeRefreshToken(userId, refreshToken, cookie);
    }

    return { accessToken };
  }

  /**
   * Rotates the refresh token. Counted per IP (`ip`, the client's req.ip) only once the cookie decrypts: a guest's
   * page load asks for a refresh to learn it has no session, and fails here before touching Redis.
   */
  public async refresh(cookie: RefreshCookie, ip: string | undefined): Promise<UserTokens> {
    const refreshToken = cookie.read();
    if (!refreshToken) {
      throw new InvalidCookiesException();
    }
    await this.limiter.hit(LIMITS.refreshPerIp, { ip });

    const refreshTokenAuth = verifyToken(refreshToken, env().API_SECRET_REFRESH);
    if (!refreshTokenAuth) {
      throw new InvalidTokenException();
    }
    const { userId, iat, authTime } = refreshTokenAuth;
    await this.users.findById(userId);
    if (iat < Number((await this.store.get(REDIS_KEY.VALID_FROM + userId)) ?? 0)) {
      throw new InvalidTokenException();
    }

    // DEL is atomic: only the first caller removes the key, so each refresh token works once.
    const used = await this.store.del(refreshKey(userId, refreshToken));
    if (!used) {
      // Reuse of a rotated or logged-out token: revoke every refresh token of this user.
      await this.deleteByPattern(`${REDIS_KEY.REFRESH_TOKEN}${userId}:*`);
      throw new InvalidTokenException();
    }

    const { accessToken, refreshToken: newRefreshToken } = this.createTokens(userId, authTime);
    await this.storeRefreshToken(userId, newRefreshToken, cookie);
    return { accessToken };
  }

  public async end(
    { exp, token: accessToken, user: { id: userId } }: AuthContext,
    cookie: RefreshCookie
  ): Promise<boolean> {
    try {
      // Block the access token first: users without "remember me" have no refresh cookie.
      await this.store.set(REDIS_KEY.BLACK_LIST + accessToken, accessToken, 'EXAT', exp);

      const refreshToken = cookie.read();
      if (refreshToken) {
        await this.store.del(refreshKey(userId, refreshToken));
      }
      cookie.clear();
      return true;
    } catch (error) {
      logger.error('Logout failed', error instanceof Error ? error : { error });
      return false;
    }
  }

  /**
   * Ends every session of the signed-in user except this one (e.g. after a password change): access tokens issued
   * before now stop authenticating, every refresh token is deleted, and this device gets fresh tokens. A refresh
   * cookie is only re-issued if this device had one (Remember Me).
   * shortcut: JWT iat has one-second resolution, so a token issued in this same second survives; store issue times in
   * ms (or a token version) if that ever matters.
   */
  public async endOtherSessions(userId: string, cookie: RefreshCookie): Promise<UserTokens> {
    // This device stays remembered only if it was: it sent a refresh cookie
    const remember = !!cookie.read();
    await this.store.set(REDIS_KEY.VALID_FROM + userId, String(nowInSeconds()));
    await this.deleteByPattern(`${REDIS_KEY.REFRESH_TOKEN}${userId}:*`);
    return this.start(userId, { remember }, cookie);
  }

  // The cookie expires with the token inside it: one lifetime, enforced by the server, mirrored by the browser
  private async storeRefreshToken(userId: string, refreshToken: string, cookie: RefreshCookie) {
    const { exp } = verifyToken(refreshToken, env().API_SECRET_REFRESH) as TokenClaims;
    await this.store.set(refreshKey(userId, refreshToken), refreshToken, 'EXAT', exp);
    cookie.write(refreshToken, exp);
  }

  /**
   * The refresh token lives for the idle limit (API_REFRESH_EXPIRED) from now, but never past the absolute limit
   * (API_SESSION_MAX_AGE) from the original sign-in, so refreshing can extend a session only up to that cap.
   */
  private createTokens(
    userId: string,
    authTime = nowInSeconds()
  ): UserTokens & { refreshToken: string } {
    const settings = env();
    const accessToken = sign({ userId }, settings.API_SECRET_JWT, {
      expiresIn: settings.API_JWT_EXPIRED, // seconds
    });
    const exp = Math.min(
      nowInSeconds() + settings.API_REFRESH_EXPIRED,
      authTime + settings.API_SESSION_MAX_AGE
    );
    const refreshToken = sign({ userId, auth_time: authTime, exp }, settings.API_SECRET_REFRESH, {
      // Unique id: two tokens signed in the same second must still differ for rotation to work.
      jwtid: randomUUID(),
    });

    return { accessToken, refreshToken };
  }

  private async deleteByPattern(match: string): Promise<void> {
    for await (const keys of this.store.scanStream({ match, count: 100 }) as AsyncIterable<
      string[]
    >) {
      if (keys.length) {
        await this.store.unlink(...keys);
      }
    }
  }
}
