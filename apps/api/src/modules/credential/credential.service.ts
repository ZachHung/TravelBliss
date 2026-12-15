import { LIMITS, RateLimiter } from '@/modules/rate-limit/rate-limiter';
import { type RefreshCookie } from '@/modules/session/refresh-cookie';
import { SessionService } from '@/modules/session/session.service';
import { UserTokens } from '@/modules/session/session.type';
import { passwordMatches } from '@/modules/user/password';
import { User } from '@/modules/user/user.entity';
import { InvalidCredentialsException, WrongPassException } from '@/modules/user/user.exception';
import { ChangePasswordInput, LoginInput } from '@/modules/user/user.input';
import { UserService } from '@/modules/user/user.service';
import { Inject, Injectable } from '@/types/inversify';

/**
 * The credential events, each with the sessions it starts or ends (ADR 0003). Above both UserService (storage) and
 * SessionService (tokens), which depends on UserService. Disconnecting a linked sign-in is LinkedSignInService's.
 */
@Injectable()
export class CredentialService {
  constructor(
    @Inject(UserService) private readonly users: UserService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(RateLimiter) private readonly limiter: RateLimiter
  ) {}

  /**
   * Checks the password and starts a session, remembered (a refresh cookie) only when asked. The account's limits
   * are counted before the password is compared, by the account found, so its username, email and phone share one
   * count; an unknown account by what was typed. `ip` is the client's (req.ip).
   */
  public async signIn(
    { usernameOrEmailOrPhone, password, hasRefresh }: LoginInput,
    cookie: RefreshCookie,
    ip: string | undefined
  ): Promise<UserTokens> {
    const user = await this.users.findByLogin(usernameOrEmailOrPhone);
    const attempt = { ip, account: user?.id ?? usernameOrEmailOrPhone };
    await this.limiter.hit(LIMITS.signInPerAccountPerIp, attempt);
    await this.limiter.hit(LIMITS.signInPerAccount, attempt);

    // Compared before anything else, even for an unknown account: one error, in the same time, either way (#260)
    const matches = await passwordMatches(user, password);
    if (!user || !matches) {
      throw new InvalidCredentialsException();
    }
    return this.sessions.start(user.id, { remember: !!hasRefresh }, cookie);
  }

  /** Ends every other session, this device's old token included, and returns fresh tokens for this device. */
  public async changePassword(
    { oldPassword, newPassword }: ChangePasswordInput,
    userId: string,
    cookie: RefreshCookie
  ): Promise<UserTokens> {
    if (!(await passwordMatches(await this.users.findById(userId), oldPassword))) {
      throw new WrongPassException();
    }
    await this.users.writePassword(newPassword, userId);
    return this.sessions.endOtherSessions(userId, cookie);
  }

  /** Ends no session: until now this user could only sign in through a linked sign-in, which a password can't leak. */
  public async setPassword(password: string, userId: string): Promise<User> {
    return this.users.setPassword(password, userId);
  }
}
