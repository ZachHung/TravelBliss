import { randomBytes } from 'crypto';
import { compare, hash } from 'bcrypt';
import { env } from '@/config/env';

export const hashPassword = (plain: string): Promise<string> => hash(plain, env().API_SALT_ROUND);

// A hash of a random secret, so nothing matches it, made once with the configured cost
let noPassword: Promise<string> | undefined;

/**
 * The hash an unknown account or a user without a password is compared against. Built once; a failed build isn't
 * kept, so the next sign-in tries again. The API builds it at startup (app.ts), so the first sign-in for an unknown
 * account costs one comparison, like every other, and a failure shows up at boot.
 */
export const noPasswordHash = (): Promise<string> =>
  (noPassword ??= hashPassword(randomBytes(32).toString('hex')).catch((error: unknown) => {
    noPassword = undefined;
    throw error;
  }));

/**
 * No user (unknown account) or no password (a linked-sign-in-only user) never matches, and still runs one bcrypt
 * comparison, against a hash nothing matches: the answer takes as long as a wrong password, so timing reveals nothing.
 * A real user's check never waits on that hash.
 */
export const passwordMatches = async (
  user: { password?: string | null } | null,
  plain: string
): Promise<boolean> => {
  if (user?.password) {
    return compare(plain, user.password);
  }
  await compare(plain, await noPasswordHash());
  return false;
};
