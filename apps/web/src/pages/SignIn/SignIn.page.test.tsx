import { render, screen, userEvent } from '@test-utils';
import { GraphQLError } from 'graphql';
import { LOGIN } from '@/graphql/mutations/login';
import { GET_ME } from '@/graphql/queries/me';
import { SessionProvider } from '@/session';
import SignInPage from './SignIn.page';

const getMeUnauthenticated = {
  request: { query: GET_ME },
  result: { errors: [new GraphQLError('Unauthenticated')] },
};

const renderPage = (mocks: NonNullable<Parameters<typeof render>[1]>['mocks']) =>
  render(
    <SessionProvider>
      <SignInPage />
    </SessionProvider>,
    { route: '/sign-in', mocks }
  );

describe('SignIn page', () => {
  it('asks for the required fields', async () => {
    renderPage([getMeUnauthenticated]);

    await userEvent.click(await screen.findByRole('button', { name: 'Sign In' }));

    expect(await screen.findAllByText('This field is required')).toHaveLength(2);
  });

  it('shows a failed sign-in next to the password field, without saying which part was wrong', async () => {
    renderPage([
      getMeUnauthenticated,
      {
        request: { query: LOGIN, variables: () => true },
        result: {
          errors: [
            new GraphQLError('Wrong username or password', {
              extensions: { code: 'INVALID_CREDENTIALS' },
            }),
          ],
        },
      },
    ]);

    await userEvent.type(await screen.findByLabelText(/phone number/i), '0123456789');
    await userEvent.type(
      screen.getByLabelText(/^password/i, { selector: 'input' }),
      'wrong-password'
    );
    await userEvent.click(screen.getByRole('button', { name: 'Sign In' }));

    const message = await screen.findByText('Wrong username or password');
    expect(screen.getByLabelText(/^password/i, { selector: 'input' })).toHaveAccessibleDescription(
      message.textContent!
    );
  });

  it('shows how long to wait once sign-in attempts are limited', async () => {
    renderPage([
      getMeUnauthenticated,
      {
        request: { query: LOGIN, variables: () => true },
        result: {
          errors: [
            new GraphQLError('Too many attempts', {
              extensions: { code: 'TOO_MANY_ATTEMPTS', retryAfterSeconds: 600 },
            }),
          ],
        },
      },
    ]);

    await userEvent.type(await screen.findByLabelText(/phone number/i), '0123456789');
    await userEvent.type(screen.getByLabelText(/^password/i, { selector: 'input' }), 'any');
    await userEvent.click(screen.getByRole('button', { name: 'Sign In' }));

    expect(
      await screen.findByText('Too many attempts. Please try again in 10 minutes.')
    ).toBeInTheDocument();
  });
});
