import { ApolloClient, gql, HttpLink, InMemoryCache } from '@apollo/client';

/**
 * The error Apollo itself rejects a mutation with when the request fails on the way: the API unreachable
 * ('network'), or answering 500 ('server'). Real ones, so tests see what the link chain produces.
 */
export const requestError = (failure: 'network' | 'server'): Promise<unknown> =>
  new ApolloClient({
    cache: new InMemoryCache(),
    link: new HttpLink({
      uri: 'http://api.test/graphql',
      fetch: async () => {
        if (failure === 'network') {
          throw new TypeError('Failed to fetch');
        }
        return new Response('Internal Server Error', { status: 500 });
      },
    }),
  })
    .mutate({
      mutation: gql`
        mutation Fails {
          fails
        }
      `,
    })
    .then(
      () => {
        throw new Error('expected the request to fail');
      },
      (error: unknown) => error
    );
