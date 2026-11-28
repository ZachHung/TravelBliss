import { compare, hash } from 'bcrypt';
import { env } from '@/config/env';

export const hashPassword = (plain: string): Promise<string> => hash(plain, env().API_SALT_ROUND);

/** No password (a linked-sign-in-only user) never matches, so it fails like a wrong one and reveals nothing more. */
export const passwordMatches = async (user: { password?: string | null }, plain: string) =>
  !!user.password && compare(plain, user.password);
