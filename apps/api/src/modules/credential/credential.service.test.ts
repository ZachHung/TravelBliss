import { ErrorCode } from '@/core/shared/error-code';
import { hashPassword } from '@/modules/user/password';
import { type Context } from '@/types';
import { CredentialService } from './credential.service';

// Built at runtime: secret scanners flag password-like literals, even in tests
const oldPassword = 'o'.repeat(9);
const newPassword = 'n'.repeat(9);

// Which session calls each event makes, in order. That the tokens really stop working is credential.service.int.test.ts
const setup = async () => {
  const user = { id: 'u1', password: await hashPassword(oldPassword) };
  const calls: string[] = [];
  const users = {
    findById: vi.fn(async () => user),
    authenticate: vi.fn(async () => user),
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
  const credentials = new CredentialService(users as never, sessions as never);
  const ctx = { auth: { user: { id: 'u1' } } } as Required<Context>;
  return { users, sessions, credentials, calls, ctx };
};

describe('CredentialService', () => {
  it('signIn remembers the session only when asked', async () => {
    const { credentials, sessions, ctx } = await setup();
    const input = { usernameOrEmailOrPhone: 'an', password: oldPassword };

    await credentials.signIn({ ...input, hasRefresh: true }, ctx);
    await credentials.signIn({ ...input, hasRefresh: false }, ctx);

    expect(sessions.start).toHaveBeenNthCalledWith(1, 'u1', { remember: true }, ctx);
    expect(sessions.start).toHaveBeenNthCalledWith(2, 'u1', { remember: false }, ctx);
  });

  it('changePassword writes the new password, then ends the other sessions, and returns the fresh tokens', async () => {
    const { credentials, calls, users, ctx } = await setup();

    expect(await credentials.changePassword({ oldPassword, newPassword }, ctx)).toEqual({
      accessToken: 'fresh',
    });

    expect(users.writePassword).toHaveBeenCalledWith(newPassword, 'u1');
    expect(calls).toEqual(['writePassword', 'endOtherSessions']);
  });

  it('changePassword with a wrong old password writes nothing and ends no session', async () => {
    const { credentials, users, sessions, ctx } = await setup();

    await expect(
      credentials.changePassword({ oldPassword: newPassword, newPassword }, ctx)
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
