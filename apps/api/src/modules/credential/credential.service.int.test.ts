import { useBackingServices } from '@integration/backing-services';
import { ErrorCode } from '@/core/shared/error-code';
import { LIMITS, RateLimiter } from '@/modules/rate-limit/rate-limiter';
import { memoryCookie } from '@/modules/session/session.fakes';
import { SessionService } from '@/modules/session/session.service';
import { hashPassword } from '@/modules/user/password';
import { User } from '@/modules/user/user.entity';
import { UserService } from '@/modules/user/user.service';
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
    writePassword: vi.fn(async () => user),
    setPassword: vi.fn(async () => user),
  };
  const limiter = new RateLimiter(backing.redis);
  const sessions = new SessionService(users as never, backing.redis, limiter);
  const credentials = new CredentialService(users as never, sessions, limiter);
  const signedIn = async (accessToken: string) => sessions.authenticate(`Bearer ${accessToken}`);
  return { users, sessions, credentials, signedIn };
};

/** A device signed in with Remember Me: its access token, and the refresh cookie it keeps. */
const device = async ({ sessions }: Awaited<ReturnType<typeof setup>>) => {
  const cookie = memoryCookie();
  const { accessToken } = await sessions.start('u1', { remember: true }, cookie);
  return { accessToken, cookie };
};

describe('CredentialService against Redis', () => {
  // A token issued in the same second as the change survives it (endOtherSessions' shortcut), so time moves on
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }));
  afterEach(() => vi.useRealTimers());
  const later = () => vi.setSystemTime(Date.now() + 1000);

  it("changePassword ends every other session, this device's old token included, and signs this device in again", async () => {
    const env = await setup();
    const thisDevice = await device(env);
    const otherDevice = await device(env);
    later();

    const { accessToken } = await env.credentials.changePassword(
      { oldPassword, newPassword },
      'u1',
      thisDevice.cookie
    );

    expect(env.users.writePassword).toHaveBeenCalledWith(newPassword, 'u1');
    expect(await env.signedIn(thisDevice.accessToken)).toBeUndefined();
    expect(await env.signedIn(otherDevice.accessToken)).toBeUndefined();
    await expect(env.sessions.refresh(otherDevice.cookie, '203.0.113.7')).rejects.toThrow();
    expect(await env.signedIn(accessToken)).toMatchObject({ user: { id: 'u1' } });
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

// Real Postgres (finding the account) and Redis (the counts): the limits are keyed by the account sign-in finds
describe('CredentialService sign-in limits against Postgres and Redis', () => {
  const setupSignIn = async () => {
    const limiter = new RateLimiter(backing.redis);
    const repository = backing.dataSource.getRepository(User);
    const users = new UserService(repository);
    const credentials = new CredentialService(
      users,
      new SessionService(users, backing.redis, limiter),
      limiter
    );
    await repository.save({
      fullName: 'Bo',
      username: 'bo',
      email: 'bo@example.com',
      phoneNumber: '+84901234567',
      password: await hashPassword(oldPassword),
    });
    return (usernameOrEmailOrPhone: string, ip: string, password = newPassword) =>
      credentials.signIn({ usernameOrEmailOrPhone, password }, memoryCookie(), ip);
  };
  const tooMany = { extensions: { code: ErrorCode.TOO_MANY_ATTEMPTS } };

  it("counts one account however it's named: username, email and phone share one count", async () => {
    const signIn = await setupSignIn();
    const names = ['bo', 'bo@example.com', '+84901234567'];
    for (let n = 0; n < LIMITS.signInPerAccountPerIp.max; n++) {
      await expect(signIn(names[n % 3], '203.0.113.1')).rejects.toMatchObject({
        extensions: { code: ErrorCode.INVALID_CREDENTIALS },
      });
    }

    await expect(signIn('bo', '203.0.113.1', oldPassword)).rejects.toMatchObject(tooMany);
  });

  it("doesn't let a guesser on one IP lock the account's owner out from another", async () => {
    const signIn = await setupSignIn();
    for (let n = 0; n < LIMITS.signInPerAccountPerIp.max; n++) {
      await signIn('bo', '203.0.113.1').catch(() => {});
    }
    await expect(signIn('bo', '203.0.113.1')).rejects.toMatchObject(tooMany);

    await expect(signIn('bo', '198.51.100.1', oldPassword)).resolves.toMatchObject({
      accessToken: expect.any(String),
    });
  });

  it('still limits one account when the guesses come from many IPs', async () => {
    const signIn = await setupSignIn();
    for (let n = 0; n < LIMITS.signInPerAccount.max; n++) {
      await expect(signIn('Ghost', `10.0.${n >> 8}.${n & 255}`)).rejects.toMatchObject({
        extensions: { code: ErrorCode.INVALID_CREDENTIALS },
      });
    }

    await expect(signIn('Ghost', '198.51.100.1')).rejects.toMatchObject(tooMany);
  });
});
