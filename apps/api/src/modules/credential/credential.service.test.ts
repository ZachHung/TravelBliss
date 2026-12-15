import { ErrorCode } from '@/core/shared/error-code';
import { memoryCookie } from '@/modules/session/session.fakes';
import { hashPassword } from '@/modules/user/password';
import { CredentialService } from './credential.service';

// Built at runtime: secret scanners flag password-like literals, even in tests
const oldPassword = 'o'.repeat(9);
const newPassword = 'n'.repeat(9);

// Which session calls each event makes, in order. That the tokens really stop working is credential.service.int.test.ts
const setup = async () => {
  const user: { id: string; password: string | null } = {
    id: 'u1',
    password: await hashPassword(oldPassword),
  };
  const calls: string[] = [];
  const users = {
    findById: vi.fn(async () => user),
    findByLogin: vi.fn(async (login: string) => (login === 'an' ? user : null)),
    writePassword: vi.fn(async () => void calls.push('writePassword')),
    setPassword: vi.fn(async () => user),
  };
  const sessions = {
    start: vi.fn(async () => ({ accessToken: 'started' })),
    endOtherSessions: vi.fn(async () => {
      calls.push('endOtherSessions');
      return { accessToken: 'fresh' };
    }),
    end: vi.fn(),
  };
  const limiter = { hit: vi.fn() };
  const credentials = new CredentialService(users as never, sessions as never, limiter as never);
  const cookie = memoryCookie();
  return { user, users, sessions, limiter, credentials, calls, cookie };
};

describe('CredentialService', () => {
  it('signIn remembers the session only when asked', async () => {
    const { credentials, sessions, cookie } = await setup();
    const input = { usernameOrEmailOrPhone: 'an', password: oldPassword };

    await credentials.signIn({ ...input, hasRefresh: true }, cookie, '203.0.113.7');
    await credentials.signIn({ ...input, hasRefresh: false }, cookie, '203.0.113.7');

    expect(sessions.start).toHaveBeenNthCalledWith(1, 'u1', { remember: true }, cookie);
    expect(sessions.start).toHaveBeenNthCalledWith(2, 'u1', { remember: false }, cookie);
  });

  it('signIn fails a wrong password, an unknown user, and a user without a password, and starts no session', async () => {
    const { credentials, sessions, user, cookie } = await setup();
    const signIn = (usernameOrEmailOrPhone: string, password: string) =>
      credentials.signIn({ usernameOrEmailOrPhone, password }, cookie, '203.0.113.7');

    await expect(signIn('an', newPassword)).rejects.toMatchObject({
      extensions: { code: ErrorCode.WRONG_PASSWORD },
    });
    await expect(signIn('nobody', oldPassword)).rejects.toMatchObject({
      extensions: { code: ErrorCode.USER_NOT_FOUND },
    });
    // Signs in only through a linked sign-in: any password is a wrong one
    user.password = null;
    await expect(signIn('an', oldPassword)).rejects.toMatchObject({
      extensions: { code: ErrorCode.WRONG_PASSWORD },
    });
    expect(sessions.start).not.toHaveBeenCalled();
  });

  it('signIn counts the attempt by the account found, or by what was typed for an unknown one, before the password', async () => {
    const { credentials, limiter, cookie } = await setup();
    limiter.hit.mockRejectedValueOnce(new Error('over the limit'));

    await expect(
      credentials.signIn(
        { usernameOrEmailOrPhone: 'an', password: oldPassword },
        cookie,
        '203.0.113.7'
      )
    ).rejects.toThrow('over the limit');
    await credentials
      .signIn({ usernameOrEmailOrPhone: 'nobody', password: oldPassword }, cookie, '203.0.113.7')
      .catch(() => {});

    expect(limiter.hit.mock.calls.map(([, attempt]) => attempt)).toEqual([
      { ip: '203.0.113.7', account: 'u1' },
      { ip: '203.0.113.7', account: 'nobody' },
      { ip: '203.0.113.7', account: 'nobody' },
    ]);
  });

  it('changePassword writes the new password, then ends the other sessions, and returns the fresh tokens', async () => {
    const { credentials, calls, users, cookie } = await setup();

    expect(await credentials.changePassword({ oldPassword, newPassword }, 'u1', cookie)).toEqual({
      accessToken: 'fresh',
    });

    expect(users.writePassword).toHaveBeenCalledWith(newPassword, 'u1');
    expect(calls).toEqual(['writePassword', 'endOtherSessions']);
  });

  it('changePassword with a wrong old password writes nothing and ends no session', async () => {
    const { credentials, users, sessions, cookie } = await setup();

    await expect(
      credentials.changePassword({ oldPassword: newPassword, newPassword }, 'u1', cookie)
    ).rejects.toMatchObject({ extensions: { code: ErrorCode.WRONG_PASSWORD } });

    expect(users.writePassword).not.toHaveBeenCalled();
    expect(sessions.endOtherSessions).not.toHaveBeenCalled();
  });

  it('setPassword ends no session', async () => {
    const { credentials, users, sessions } = await setup();

    await credentials.setPassword(newPassword, 'u1');

    expect(users.setPassword).toHaveBeenCalledWith(newPassword, 'u1');
    expect(sessions.end).not.toHaveBeenCalled();
    expect(sessions.endOtherSessions).not.toHaveBeenCalled();
  });
});
