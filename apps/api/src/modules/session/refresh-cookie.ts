import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { env } from '@/config/env';
import { type Context } from '@/types';
import { cookieOptions } from '@/utils/helpers';

/**
 * The refresh cookie of one request, at the session seam: SessionService decides the token and when it expires,
 * this only carries it (#207). In production the encrypted `_rf` cookie (httpRefreshCookie); in tests, memory.
 */
export interface RefreshCookie {
  /** The refresh token this browser sent, or undefined when it sent none or one that doesn't decrypt. */
  read: () => string | undefined;
  /** Sets it to expire exactly at `exp` (Unix seconds), the token's own expiry (ADR 0004). */
  write: (token: string, exp: number) => void;
  clear: () => void;
}

// ':' is not allowed in cookie names (cookie@0.7 throws)
const refreshCookieName = (): string => `${env().API_COOKIE_NAME}_rf`;
const encryptionKey = () => Buffer.from(env().API_ENCRYPTION_KEY);
const GCM_PREFIX = 'gcm';

// AES-256-GCM is authenticated: a tampered cookie fails to decrypt instead of decrypting to something else
const encrypt = (text: string): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(text), cipher.final()]);
  return [
    GCM_PREFIX,
    iv.toString('hex'),
    cipher.getAuthTag().toString('hex'),
    encrypted.toString('hex'),
  ].join(':');
};

/**
 * Reads a refresh cookie written before cookies moved to AES-256-GCM; every refresh rewrites it as GCM.
 * shortcut: unauthenticated CBC, kept only so existing sessions survive the switch; delete it once
 * API_SESSION_MAX_AGE (90 days) has passed since the switch shipped, when no CBC cookie can still be valid.
 */
const legacyCbcDecrypt = (text: string): string => {
  const [iv, ...rest] = text.split(':');
  const decipher = createDecipheriv('aes-256-cbc', encryptionKey(), Buffer.from(iv, 'hex'));
  return Buffer.concat([
    decipher.update(Buffer.from(rest.join(':'), 'hex')),
    decipher.final(),
  ]).toString();
};

const decrypt = (text: string): string => {
  const [prefix, iv, tag, encrypted] = text.split(':');
  if (prefix !== GCM_PREFIX) {
    return legacyCbcDecrypt(text);
  }
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'hex'));
  decipher.setAuthTag(Buffer.from(tag, 'hex'));
  return Buffer.concat([
    decipher.update(Buffer.from(encrypted, 'hex')),
    decipher.final(),
  ]).toString();
};

/** The browser's `_rf` cookie: encrypted, httpOnly, and cleared with the attributes it was set with. */
export const httpRefreshCookie = ({ req, res }: Pick<Context, 'req' | 'res'>): RefreshCookie => ({
  read: () => {
    const value = req.cookies?.[refreshCookieName()];
    if (!value) {
      return;
    }
    try {
      return decrypt(value);
    } catch {
      // Tampered or undecryptable: as if absent
    }
  },
  write: (token, exp) =>
    res.cookie(
      refreshCookieName(),
      encrypt(token),
      cookieOptions({ expires: new Date(exp * 1000) })
    ),
  clear: () => res.clearCookie(refreshCookieName(), cookieOptions({})),
});
