import { type RefreshCookie } from './refresh-cookie';

type MemoryCookie = RefreshCookie & { token?: string; exp?: number; cleared: boolean };

/**
 * A RefreshCookie in memory: what a browser keeps and sends back. A new one starts empty, or holding the token
 * another sent (`memoryCookie(other.token)`: a second request from the same browser, after the first was answered).
 */
export const memoryCookie = (sent?: string): MemoryCookie => {
  const cookie: MemoryCookie = {
    token: sent,
    cleared: false,
    read: () => cookie.token,
    write: (token, exp) => {
      cookie.token = token;
      cookie.exp = exp;
    },
    clear: () => {
      cookie.token = undefined;
      cookie.cleared = true;
    },
  };
  return cookie;
};
