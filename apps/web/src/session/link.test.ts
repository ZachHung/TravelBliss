import {
  ApolloClient,
  ApolloLink,
  CombinedGraphQLErrors,
  gql,
  InMemoryCache,
} from '@apollo/client';
import { Observable } from 'rxjs';
import { createSessionLink } from './link';
import { accessToken, signedIn, signedOut } from './token';

const query = gql`
  query Q {
    me {
      id
    }
  }
`;

const unauthenticated = {
  errors: [{ message: 'nope', extensions: { code: 'UNAUTHENTICATED' } }],
};

// Fails with UNAUTHENTICATED unless the request carries `Bearer good`.
const setup = (refreshResponse: Response) => {
  const fetchMock = vi.fn().mockResolvedValue(refreshResponse);
  vi.stubGlobal('fetch', fetchMock);
  const seen: (string | undefined)[] = [];
  const server = new ApolloLink(
    (operation) =>
      new Observable((o) => {
        const auth = operation.getContext().headers?.authorization;
        seen.push(auth);
        o.next(auth === 'Bearer good' ? { data: { me: { id: '1' } } } : unauthenticated);
        o.complete();
      })
  );
  const client = new ApolloClient({
    cache: new InMemoryCache(),
    link: createSessionLink('/gql').concat(server),
  });
  return {
    fetchMock,
    seen,
    run: () => client.query({ query, fetchPolicy: 'no-cache' }).catch((e) => e),
  };
};

describe('createSessionLink', () => {
  beforeEach(() => signedOut());
  afterEach(() => vi.unstubAllGlobals());

  it('sends the stored token without refreshing', async () => {
    signedIn('good');
    const { fetchMock, seen, run } = setup(new Response('{}'));

    await run();

    expect(seen).toEqual(['Bearer good']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refreshes once and retries with the new token when unauthenticated', async () => {
    const { fetchMock, seen, run } = setup(
      new Response(JSON.stringify({ data: { refreshToken: { accessToken: 'good' } } }))
    );

    const result = await run();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([undefined, 'Bearer good']);
    expect(result).toMatchObject({ data: { me: { id: '1' } } });
  });

  it('surfaces the original error when the refresh fails', async () => {
    const { seen, run } = setup(
      new Response(JSON.stringify({ errors: [{ message: 'no cookie' }] }))
    );

    const result = await run();

    expect(seen).toHaveLength(1);
    expect(CombinedGraphQLErrors.is(result)).toBe(true);
  });

  it('fails with the outage, not as a sign-out, when the refresh itself fails or is rate-limited, and keeps the token', async () => {
    signedIn('expired');
    const { fetchMock, run } = setup(
      new Response(JSON.stringify({ data: { refreshToken: { accessToken: 'good' } } }))
    );
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response('<html>502 Bad Gateway</html>', { status: 502 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ errors: [{ message: 'x', extensions: { code: 'TOO_MANY_ATTEMPTS' } }] })
        )
      );

    for (const outage of [await run(), await run(), await run()]) {
      expect(CombinedGraphQLErrors.is(outage)).toBe(false);
      expect(accessToken()).toBe('expired');
    }
    // Nothing left pending: the next request refreshes again, and this time it works
    expect(await run()).toMatchObject({ data: { me: { id: '1' } } });
  });

  it('lets one tab refresh at a time, so two tabs never spend the same refresh cookie', async () => {
    // A Web Lock stand-in: callbacks for the same lock run one after another
    let tail = Promise.resolve();
    const locks = {
      request: vi.fn((_name: string, run: () => Promise<unknown>) => {
        const result = tail.then(run);
        tail = result.then(
          () => undefined,
          () => undefined
        );
        return result;
      }),
    };
    vi.stubGlobal('navigator', { ...navigator, locks });
    let inFlight = 0;
    let maxInFlight = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        maxInFlight = Math.max(maxInFlight, ++inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight -= 1;
        return new Response(JSON.stringify({ data: { refreshToken: { accessToken: 'good' } } }));
      })
    );
    const server = new ApolloLink(
      (operation) =>
        new Observable((o) => {
          const ok = operation.getContext().headers?.authorization === 'Bearer good';
          o.next(ok ? { data: { me: { id: '1' } } } : unauthenticated);
          o.complete();
        })
    );
    // Two tabs: each loads its own copy of the session modules, so its own token and `pending`, as a real tab does
    const tab = async () => {
      vi.resetModules();
      const { createSessionLink: tabLink } = await import('./link');
      return new ApolloClient({ cache: new InMemoryCache(), link: tabLink('/gql').concat(server) });
    };
    const tabs = [await tab(), await tab()];

    const results = await Promise.all(
      tabs.map((client) => client.query({ query, fetchPolicy: 'no-cache' }))
    );

    expect(maxInFlight).toBe(1);
    expect(locks.request).toHaveBeenCalledTimes(2);
    expect(locks.request).toHaveBeenCalledWith('travelbliss-session-refresh', expect.any(Function));
    expect(results.map((r) => r.data)).toEqual([{ me: { id: '1' } }, { me: { id: '1' } }]);
  });
});
