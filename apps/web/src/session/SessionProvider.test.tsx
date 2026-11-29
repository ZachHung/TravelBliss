import { ApolloLink } from '@apollo/client';
import { render, screen, userEvent, waitFor } from '@test-utils';
import { GraphQLError } from 'graphql';
import { Route, Routes, useLocation } from 'react-router';
import { Observable } from 'rxjs';
import { LOGIN } from '@/graphql/mutations/login';
import { LOGOUT } from '@/graphql/mutations/logout';
import { GET_ME } from '@/graphql/queries/me';
import ProtectedRoute from '@/routes/ProtectedRoute';
import PublicRoute from '@/routes/PublicRoute';
import { createSessionLink } from './link';
import SessionProvider from './SessionProvider';
import { signedOut } from './token';
import useSession from './useSession';

const me = {
  __typename: 'User',
  id: '1',
  username: 'an',
  phoneNumber: '0123456789',
  lastName: 'Nguyen',
  firstName: 'An',
  email: 'an@example.com',
  age: 20,
  birthday: '2005-01-01',
  fullName: 'An Nguyen',
};

const getMeOk = { request: { query: GET_ME }, result: { data: { me } } };
const getMeUnauthenticated = {
  request: { query: GET_ME },
  result: { errors: [new GraphQLError('Unauthenticated')] },
};
const loginOk = {
  request: { query: LOGIN, variables: () => true },
  result: { data: { login: { __typename: 'AuthPayload', accessToken: 'token' } } },
};

const Consumer = () => {
  const { user, signIn, signOut } = useSession();
  const { pathname } = useLocation();

  return (
    <>
      <p>{user ? `Hello ${user.firstName}` : 'Guest'}</p>
      <p>path {pathname}</p>
      <button
        type="button"
        onClick={() =>
          signIn({ usernameOrEmailOrPhone: '0123456789', password: 'secret', hasRefresh: false })
        }
      >
        login
      </button>
      <button type="button" onClick={signOut}>
        logout
      </button>
    </>
  );
};

const renderProvider = (mocks: Parameters<typeof render>[1] extends infer O ? O : never) =>
  render(
    <Routes>
      <Route
        path="*"
        element={
          <SessionProvider>
            <Consumer />
          </SessionProvider>
        }
      />
    </Routes>,
    { route: '/sign-in', ...mocks }
  );

describe('SessionProvider', () => {
  it('loads the current user on mount', async () => {
    renderProvider({ mocks: [getMeOk] });

    expect(await screen.findByText('Hello An')).toBeInTheDocument();
  });

  it('starts as a guest when the user is not authenticated', async () => {
    renderProvider({ mocks: [getMeUnauthenticated] });

    await waitFor(() => expect(screen.getByText('Guest')).toBeInTheDocument());
  });

  it('logs in and fetches the user, leaving navigation to the route guards', async () => {
    renderProvider({ mocks: [getMeUnauthenticated, loginOk, getMeOk] });

    await userEvent.click(await screen.findByRole('button', { name: 'login' }));

    expect(await screen.findByText('Hello An')).toBeInTheDocument();
    expect(screen.getByText('path /sign-in')).toBeInTheDocument();
  });

  it('clears the user on logout', async () => {
    renderProvider({
      mocks: [getMeOk, { request: { query: LOGOUT }, result: { data: { logout: true } } }],
    });
    await screen.findByText('Hello An');

    await userEvent.click(screen.getByRole('button', { name: 'logout' }));

    expect(await screen.findByText('Guest')).toBeInTheDocument();
  });

  it('returns to the protected page it came from after login', async () => {
    render(
      <SessionProvider>
        <Routes>
          <Route element={<PublicRoute />}>
            <Route path="/sign-in" element={<Consumer />} />
          </Route>
          <Route element={<ProtectedRoute />}>
            <Route path="/protected" element={<p>Secret page</p>} />
          </Route>
          <Route path="*" element={<Consumer />} />
        </Routes>
      </SessionProvider>,
      // The user query answers after login does, as it does over the network
      { route: '/protected', mocks: [getMeUnauthenticated, loginOk, { ...getMeOk, delay: 50 }] }
    );

    await userEvent.click(await screen.findByRole('button', { name: 'login' }));

    expect(await screen.findByText('Secret page')).toBeInTheDocument();
  });

  it('never shows any guest UI while restoring a session on reload', async () => {
    const signInRendered = vi.fn();
    const SignInSpy = () => {
      signInRendered();
      return <p>Sign in page</p>;
    };
    // Stands in for the header, which sits outside the route guards
    const guestHeaderRendered = vi.fn();
    const HeaderSpy = () => {
      const { user } = useSession();
      if (!user) {
        guestHeaderRendered();
      }
      return null;
    };
    render(
      <SessionProvider>
        <HeaderSpy />
        <Routes>
          <Route element={<PublicRoute />}>
            <Route path="/sign-in" element={<SignInSpy />} />
          </Route>
          <Route element={<ProtectedRoute />}>
            <Route path="/protected" element={<p>Secret page</p>} />
          </Route>
        </Routes>
      </SessionProvider>,
      { route: '/protected', mocks: [{ ...getMeOk, delay: 50 }] }
    );

    expect(await screen.findByText('Secret page')).toBeInTheDocument();
    expect(signInRendered).not.toHaveBeenCalled();
    expect(guestHeaderRendered).not.toHaveBeenCalled();
  });

  describe('with the real session link', () => {
    // A fake API: `Login` hands out a token, and `GetMe` answers only a request that carries it
    const api = new ApolloLink(
      (operation) =>
        new Observable((o) => {
          const signedInRequest = operation.getContext().headers?.authorization === 'Bearer token';
          const answers: Record<string, ApolloLink.Result> = {
            Login: { data: { login: { __typename: 'AuthPayload', accessToken: 'token' } } },
            LogOut: { data: { logout: true } },
            GetMe: signedInRequest
              ? { data: { me } }
              : { errors: [{ message: 'nope', extensions: { code: 'UNAUTHENTICATED' } }] },
          };
          o.next(answers[operation.operationName!]!);
          o.complete();
        })
    );
    // The refresh cookie, as the API answers refreshToken: refused, or exchanged for the token
    const cookie = (accessToken: string | null) =>
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          Response.json(
            accessToken
              ? { data: { refreshToken: { accessToken } } }
              : { errors: [{ message: 'no cookie' }] }
          )
        )
      );
    const renderSession = () =>
      render(
        <Routes>
          <Route
            path="*"
            element={
              <SessionProvider>
                <Consumer />
              </SessionProvider>
            }
          />
        </Routes>,
        { route: '/sign-in', link: createSessionLink('/gql').concat(api) }
      );
    beforeEach(() => signedOut());
    afterEach(() => vi.unstubAllGlobals());

    it('signs in with the token login returns, and signs out to a guest the cookie no longer refreshes', async () => {
      cookie(null);
      const { unmount } = renderSession();
      await screen.findByText('Guest');

      await userEvent.click(screen.getByRole('button', { name: 'login' }));
      // GetMe answered only because the link sent the token login returned
      expect(await screen.findByText('Hello An')).toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'logout' }));
      expect(await screen.findByText('Guest')).toBeInTheDocument();
      // A reload in the same tab: a token left behind would sign it straight back in
      unmount();
      renderSession();
      expect(await screen.findByText('Guest')).toBeInTheDocument();
    });

    it('restores the session on reload: no token yet, so the cookie is exchanged for one', async () => {
      cookie('token');

      renderSession();

      expect(await screen.findByText('Hello An')).toBeInTheDocument();
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  });
});
