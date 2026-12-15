import { createHash } from 'crypto';
import { Redis } from 'ioredis';
import TOKEN from '@/core/container/types.container';
import { Inject, Injectable } from '@/types/inversify';
import { TooManyAttemptsException } from './rate-limit.exception';

/** What an attempt is counted by: the client's IP, the account it names, or both together. */
type Part = 'ip' | 'account';

export interface Limit {
  name: string;
  max: number;
  windowSeconds: number;
  by: readonly Part[];
}

/**
 * Who is attempting: the client's IP (req.ip; undefined once its socket has closed) and, for sign-in, the account it
 * names, as a user id or the text typed. The limiter decides how each is counted.
 */
export interface Attempt {
  ip: string | undefined;
  account?: string;
}

/**
 * IPv6 by its /64: one household or server usually holds a whole /64, so counting each address would let it change
 * address on every request. IPv4 (and IPv4 behind `::ffff:`) by the address.
 */
const clientKey = (ip: string | undefined): string => {
  if (!ip) {
    return 'unknown';
  }
  if (!ip.includes(':')) {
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

// The text typed has no length limit: hashed, so a huge string can't make a huge Redis key. ' AN ' and 'an' are one
const accountKey = (account: string): string =>
  createHash('sha256').update(account.trim().toLowerCase()).digest('hex');

const keyPart = (part: Part, { ip, account }: Attempt): string => {
  if (part === 'ip') {
    return clientKey(ip);
  }
  if (account === undefined) {
    throw new Error('This limit counts by account, but the attempt names none');
  }
  return accountKey(account);
};

/**
 * Every limit on guests' attempts, in one place (#260). Per-IP limits leave room for many people behind one shared
 * address (a campus, an office, a carrier's NAT). In development every request comes from loopback, so all of
 * them share one count, which the dev Redis keeps across restarts: a developer who hits a limit waits out its window.
 */
export const LIMITS = {
  // Counted by CredentialService.signIn, by the account found, so its username, email and phone share one count.
  // Per account and IP stops one guesser; the looser count across IPs slows many, and locking a user out with it
  // takes several IPs, each also held by signInPerIp.
  // Chosen tradeoffs (#260, PR #261):
  // - Every attempt counts, successful ones too, and is counted before the password is compared. Checking first and
  //   counting only failures would let simultaneous guesses all pass the check before any is counted; one atomic
  //   INCR per attempt can't be raced.
  // - A guesser on the owner's own IP (one NAT) can fill the account-and-IP count, and the owner is then refused
  //   from that IP for up to 15 minutes. No count can tell them apart: once it is full, the password is never
  //   compared, and comparing it past the limit to let a correct one through would give the guesser unlimited
  //   guesses. The owner can still sign in from any other IP, and a remembered session isn't affected.
  signInPerAccountPerIp: {
    name: 'signIn:accountIp',
    max: 10,
    windowSeconds: 15 * 60,
    by: ['account', 'ip'],
  },
  signInPerAccount: { name: 'signIn:account', max: 100, windowSeconds: 15 * 60, by: ['account'] },
  signInPerIp: { name: 'signIn:ip', max: 100, windowSeconds: 15 * 60, by: ['ip'] },
  registerPerIp: { name: 'register:ip', max: 20, windowSeconds: 60 * 60, by: ['ip'] },
  linkedSignInStartPerIp: {
    name: 'linkedSignInStart:ip',
    max: 20,
    windowSeconds: 15 * 60,
    by: ['ip'],
  },
  // Counted by SessionService.refresh, only once a refresh cookie decrypts: a guest's page load asks for a refresh
  // to learn it has no session, and isn't counted
  refreshPerIp: { name: 'refresh:ip', max: 60, windowSeconds: 60, by: ['ip'] },
} satisfies Record<string, Limit>;

/**
 * Fixed-window counters in Redis, so they hold across API restarts and deploys. Resolvers use it through
 * `@RateLimit` (rate-limit.decorator.ts) for limits by IP; a limit by something only a module knows, such as the
 * account a sign-in found, is hit by that module.
 */
@Injectable()
export class RateLimiter {
  constructor(@Inject(TOKEN.Store.Redis) private readonly store: Redis) {}

  /** Counts one attempt, and throws TooManyAttemptsException once it is over the limit in this window. */
  public async hit({ name, max, windowSeconds, by }: Limit, attempt: Attempt): Promise<void> {
    const redisKey = `rateLimit:${name}:${by.map((part) => keyPart(part, attempt)).join(':')}`;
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
