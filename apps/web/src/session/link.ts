import { ApolloLink, CombinedGraphQLErrors } from '@apollo/client';
import { SetContextLink } from '@apollo/client/link/context';
import { ErrorLink } from '@apollo/client/link/error';
import { ErrorCode } from '@generated/codegen/enums';
import { from, mergeMap, throwError } from 'rxjs';
import { accessToken, refreshFromCookie } from './token';

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** Adds the access token to every request, and on UNAUTHENTICATED gets one from the cookie once and retries. */
export const createSessionLink = (uri: string | undefined) => {
  const header = new SetContextLink(({ headers }) => {
    const token = accessToken();
    return { headers: token ? { ...headers, ...bearer(token) } : headers };
  });

  const retry = new ErrorLink(({ error, operation, forward }) => {
    const unauthenticated =
      CombinedGraphQLErrors.is(error) &&
      error.errors.some((e) => e.extensions?.code === ErrorCode.UNAUTHENTICATED);

    // Never retry the refresh itself, and retry each operation only once.
    if (
      !unauthenticated ||
      operation.operationName === 'RefreshToken' ||
      operation.getContext().retried
    ) {
      return;
    }

    return from(refreshFromCookie(uri)).pipe(
      mergeMap((token) => {
        if (!token) {
          return throwError(() => error);
        }
        operation.setContext(({ headers }: { headers?: object }) => ({
          retried: true,
          headers: { ...headers, ...bearer(token) },
        }));
        return forward(operation);
      })
    );
  });

  return ApolloLink.from([header, retry]);
};
