import { useBackingServices } from '@integration/backing-services';
import { ErrorCode } from '@/core/shared/error-code';
import { ctx, fakeRes } from '@/modules/session/session.fakes';
import { SessionService } from '@/modules/session/session.service';
import { hashPassword } from '@/modules/user/password';
import { type Context } from '@/types';
import { CredentialService } from './credential.service';

// Built at runtime: secret scanners flag password-like literals, even in tests
const oldPassword = 'o'.repeat(9);
const newPassword = 'n'.repeat(9);

const backing = useBackingServices();

// The real SessionService over real Redis, so each test checks which tokens still sign in
const setup = async () => {
  const user = { id: 'u1', password: await hashPassword(oldPassword) };
  const users = {
    findById: vi.fn(async () => user),
    authenticate: vi.fn(async () => user),
    writePassword: vi.fn(async () => user),
    setPassword: vi.fn(async () => user),
  };
  const sessions = new SessionService(users as never, backing.redis);
  const credentials = new CredentialService(users as never, sessions);
  const signedIn = async (accessToken: string) => sessions.authenticate(`Bearer ${accessToken}`);
  return { users, sessions, credentials, signedIn };
};

/** A device signed in with Remember Me: its access token, and its request context for the next call. */
const device = async ({ sessions, signedIn }: Awaited<ReturnType<typeof setup>>) => {
  const res = fakeRes();
  const { accessToken } = await sessions.start('u1', { remember: true }, ctx(res));
  const auth = (await signedIn(accessToken))!;
  return { accessToken, res, ctx: { ...ctx(fakeRes(), res.cookies), auth } as Required<Context> };
};

describe('CredentialService', () => {
  // A token issued in the same second as the change survives it (endOtherSessions' shortcut), so time moves on
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }));
  afterEach(() => vi.useRealTimers());
  const later = () => vi.setSystemTime(Date.now() + 1000);

  it('signIn starts a session, remembered by a refresh cookie only when asked', async () => {
    const { credentials, signedIn } = await setup();
    const input = { usernameOrEmailOrPhone: 'an', password: oldPassword };

    const remembered = fakeRes();
    const { accessToken } = await credentials.signIn(
      { ...input, hasRefresh: true },
      ctx(remembered)
    );
    const forgotten = fakeRes();
    await credentials.signIn({ ...input, hasRefresh: false }, ctx(forgotten));

    expect(await signedIn(accessToken)).toMatchObject({ user: { id: 'u1' } });
    expect(Object.keys(remembered.cookies)).toEqual(['tb_rf']);
    expect(forgotten.cookies).toEqual({});
  });

  it("changePassword ends every other session, this device's old token included, and signs this device in again", async () => {
    const env = await setup();
    const thisDevice = await device(env);
    const otherDevice = await device(env);
    later();

    const { accessToken } = await env.credentials.changePassword(
      { oldPassword, newPassword },
      thisDevice.ctx
    );

    expect(env.users.writePassword).toHaveBeenCalledWith(newPassword, 'u1');
    expect(await env.signedIn(thisDevice.accessToken)).toBeUndefined();
    expect(await env.signedIn(otherDevice.accessToken)).toBeUndefined();
    await expect(env.sessions.refresh(ctx(fakeRes(), otherDevice.res.cookies))).rejects.toThrow();
    expect(await env.signedIn(accessToken)).toMatchObject({ user: { id: 'u1' } });
  });

  it('changePassword with a wrong old password changes nothing and ends no session', async () => {
    const env = await setup();
    const thisDevice = await device(env);
    later();

    await expect(
      env.credentials.changePassword({ oldPassword: newPassword, newPassword }, thisDevice.ctx)
    ).rejects.toMatchObject({ extensions: { code: ErrorCode.WRONG_PASSWORD } });

    expect(env.users.writePassword).not.toHaveBeenCalled();
    expect(await env.signedIn(thisDevice.accessToken)).toMatchObject({ user: { id: 'u1' } });
  });

  it('setPassword ends no session: the current token still signs in', async () => {
    const env = await setup();
    const thisDevice = await device(env);
    later();

    await env.credentials.setPassword(newPassword, 'u1');

    expect(env.users.setPassword).toHaveBeenCalledWith(newPassword, 'u1');
    expect(await env.signedIn(thisDevice.accessToken)).toMatchObject({ user: { id: 'u1' } });
  });
});
