import { randomBytes } from 'crypto';
import { compare, hash } from 'bcrypt';
import { env } from '@/config/env';

export const hashPassword = (plain: string): Promise<string> => hash(plain, env().API_SALT_ROUND);

// A hash of a random secret, so nothing matches it, made once with the configured cost
let noPassword: Promise<string> | undefined;

/**
 * No user (unknown account) or no password (a linked-sign-in-only user) never matches, and still runs one bcrypt
 * comparison, against a hash nothing matches: the answer takes as long as a wrong password, so timing reveals nothing.
 */
export const passwordMatches = async (
  user: { password?: string | null } | null,
  plain: string
): Promise<boolean> => {
  noPassword ??= hashPassword(randomBytes(32).toString('hex'));
  const matches = await compare(plain, user?.password ?? (await noPassword));
  return !!user?.password && matches;
};
