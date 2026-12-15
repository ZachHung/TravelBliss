import { ErrorCode } from '@generated/codegen/enums';
import { print, type GraphQLFormattedError } from 'graphql';
import { REFRESH_TOKEN } from '@/graphql/mutations/refreshToken';

/*
 * This tab's access token. Kept in memory only: the API reads it from the Authorization header, and the refresh
 * token lives in an httpOnly cookie. One module owns it (#208): SessionProvider says when the user signed in or out,
 * the session link reads it and asks for a new one.
 */
let token: string | null = null;
// One refresh request per tab at a time, so parallel failures don't each rotate the refresh cookie
let pending: Promise<string | null> | null = null;

/** What the session link sends as `Authorization: Bearer`, or null for a guest. */
export const accessToken = () => token;

/** After `login`: the token it returned. */
export const signedIn = (accessTokenFromLogin: string | null) => {
  token = accessTokenFromLogin;
};

/** After `logout`. */
export const signedOut = () => {
  token = null;
};

/**
 * Tabs share the refresh cookie. Two tabs refreshing with it at the same moment look like token reuse to the API,
 * which then revokes every session. A Web Lock (shared by all tabs of this origin) makes them take turns, so the
 * second tab sends the cookie the first one just received. Without Web Locks, refresh directly.
 */
const oneTabAtATime = <T>(refresh: () => Promise<T>): Promise<T> =>
  globalThis.navigator?.locks
    ? globalThis.navigator.locks.request('travelbliss-session-refresh', refresh)
    : refresh();

/**
 * A new access token from the refresh cookie, stored for the next requests; null when the cookie is missing or
 * refused. This is how a tab gets its first token after a reload or a linked sign-in's redirect back: no token yet,
 * so the first request answers UNAUTHENTICATED, and the session link calls this.
 */
export const refreshFromCookie = (uri: string | undefined): Promise<string | null> =>
  (pending ??= oneTabAtATime(() =>
    fetch(uri ?? '/graphql', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operationName: 'RefreshToken', query: print(REFRESH_TOKEN) }),
    })
  )
    // An answer without a token (no cookie, or the API refused it) is the one expected failure: a guest. A failed
    // fetch, an unreadable body or a rate limit rejects instead, so it shows as an outage and keeps the token it had
    .then(async (res) => {
      const body = await res.json();
      if (
        body.errors?.some(
          ({ extensions }: GraphQLFormattedError) =>
            extensions?.code === ErrorCode.TOO_MANY_ATTEMPTS
        )
      ) {
        throw new Error('Session refresh rate-limited');
      }
      return body.data?.refreshToken?.accessToken ?? null;
    })
    .then((refreshed: string | null) => {
      token = refreshed;
      return refreshed;
    })
    .finally(() => {
      pending = null;
    }));
