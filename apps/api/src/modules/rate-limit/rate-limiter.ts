import { Redis } from 'ioredis';
import { type ResolverData } from 'type-graphql';
import TOKEN from '@/core/container/types.container';
import { httpRefreshCookie } from '@/modules/session/refresh-cookie';
import { type Context } from '@/types';
import { Inject, Injectable } from '@/types/inversify';
import { TooManyAttemptsException } from './rate-limit.exception';

export interface Window {
  name: string;
  max: number;
  windowSeconds: number;
}

/** A window, and what each request is counted by (the client's IP); null when this request isn't counted at all. */
export interface Limit extends Window {
  key: (data: ResolverData<Context>) => string | undefined | null;
}

/**
 * What a client's IP is counted by. IPv6 by its /64: one household or server usually holds a whole /64, so counting
 * each address would let it change address on every request. IPv4 (and IPv4 behind `::ffff:`) by the address.
 */
export const clientKey = (ip: string | undefined): string | undefined => {
  if (!ip?.includes(':')) {
    return ip;
  }
  if (ip.toLowerCase().startsWith('::ffff:') && ip.includes('.')) {
    return ip.slice('::ffff:'.length);
  }
  const [head, tail] = ip.split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  return `${groups
    .slice(0, 4)
    .map((group) => parseInt(group, 16).toString(16))
    .join(':')}::/64`;
};

// req.ip is the real client behind Funnel and Caddy (TRUSTED_PROXIES)
const byIp = ({ context }: ResolverData<Context>) => clientKey(context.req.ip);
// A guest's page load asks for a refresh to learn it has no session: without a cookie that decrypts, the refresh fails
// before it touches Redis, so only a refresh that carries one is counted
const byIpWithRefreshCookie = (data: ResolverData<Context>) =>
  httpRefreshCookie(data.context).read() ? byIp(data) : null;

/**
 * Every limit on guests' attempts, in one place (#260). Per-IP limits leave room for many people behind one shared
 * address (a campus, an office, a carrier's NAT). In development every request comes from loopback, so all of
 * them share one count, which the dev Redis keeps across restarts: a developer who hits a limit waits out its window.
 */
export const LIMITS = {
  // Counted in UserService.authenticate, by the account found, so its username, email and phone share one count.
  // Per account and IP stops one guesser; the looser count across IPs slows many, and locking a user out with it
  // takes several IPs, each also held by signInPerIp
  signInPerAccountPerIp: { name: 'signIn:accountIp', max: 10, windowSeconds: 15 * 60 },
  signInPerAccount: { name: 'signIn:account', max: 100, windowSeconds: 15 * 60 },
  signInPerIp: { name: 'signIn:ip', max: 100, windowSeconds: 15 * 60, key: byIp },
  registerPerIp: { name: 'register:ip', max: 20, windowSeconds: 60 * 60, key: byIp },
  linkedSignInStartPerIp: {
    name: 'linkedSignInStart:ip',
    max: 20,
    windowSeconds: 15 * 60,
    key: byIp,
  },
  refreshPerIp: { name: 'refresh:ip', max: 60, windowSeconds: 60, key: byIpWithRefreshCookie },
} satisfies Record<string, Window | Limit>;

/**
 * Fixed-window counters in Redis, so they hold across API restarts and deploys. Resolvers use it through
 * `@RateLimit` (rate-limit.decorator.ts); a limit keyed by something only a service knows calls `hit` itself.
 */
@Injectable()
export class RateLimiter {
  constructor(@Inject(TOKEN.Store.Redis) private readonly store: Redis) {}

  /** Counts one attempt for `key`, and throws TooManyAttemptsException once it is over the limit in this window. */
  public async hit({ name, max, windowSeconds }: Window, key: string | undefined): Promise<void> {
    // req.ip is undefined only once the socket has closed: those share one counter
    const redisKey = `rateLimit:${name}:${key ?? 'unknown'}`;
    // One round trip; INCR is atomic, and EXPIRE NX starts the window on the first hit only
    const results = await this.store
      .multi()
      .incr(redisKey)
      .expire(redisKey, windowSeconds, 'NX')
      .ttl(redisKey)
      .exec();
    const failed = results?.find(([error]) => error);
    if (!results || failed) {
      throw failed?.[0] ?? new Error(`Rate limit transaction for ${name} was aborted`);
    }
    const [[, count], , [, ttl]] = results as [unknown, number][];
    if (count > max) {
      throw new TooManyAttemptsException(Math.max(ttl, 1));
    }
  }
}
