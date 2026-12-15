import { randomUUID } from 'node:crypto';
import { useBackingServices } from '@integration/backing-services';
import { barrier } from '@integration/barrier';
import { EntityManager } from 'typeorm';
import { ErrorCode } from '@/core/shared/error-code';
import { RateLimiter } from '@/modules/rate-limit/rate-limiter';
import { User } from '@/modules/user/user.entity';
import { UserService } from '@/modules/user/user.service';
import { type Context } from '@/types';
import { LinkedSignIn } from './linked-sign-in.entity';
import { LinkedSignInService } from './linked-sign-in.service';
import { SignInProviderName, type ProviderProfile } from './providers/sign-in-provider';

const { GOOGLE } = SignInProviderName;
const backing = useBackingServices();
// Spies on shared objects (TypeORM caches one repository per entity) go after every test, even a failing one
afterEach(() => vi.restoreAllMocks());

// The fake provider's code is the profile it returns, so each test picks who signs in
const fakeProvider = {
  name: GOOGLE,
  authorizationUrl: (state: string) => new URL(`https://provider.test/auth?state=${state}`),
  fetchProfile: async (code: string) => JSON.parse(code) as ProviderProfile,
};
const code = (profile: Partial<ProviderProfile> = {}) =>
  JSON.stringify({
    providerUserId: 'g-1',
    email: 'an@example.com',
    emailVerified: true,
    fullName: 'An',
    ...profile,
  });

// Real Postgres (users, links, their unique constraint and row locks) and Redis (the flows); sessions are not storage
const setup = async () => {
  const users = backing.dataSource.getRepository(User);
  const links = backing.dataSource.getRepository(LinkedSignIn);
  const sessions = { start: vi.fn(), end: vi.fn(), endOtherSessions: vi.fn() };
  const service = new LinkedSignInService(
    [fakeProvider],
    links,
    new UserService(users, new RateLimiter(backing.redis)),
    sessions as never,
    backing.redis
  );
  const withPassword = await users.save({
    fullName: 'Has Password',
    username: 'haspassword',
    email: 'taken@example.com',
    password: 'hash',
  });
  /** The user a provider account is linked to. */
  const linkedUser = async (providerUserId = 'g-1') =>
    (await links.findOneByOrFail({ providerUserId })).userId;
  return { service, sessions, users, links, passwordUserId: withPassword.id, linkedUser };
};

// A browser: keeps the state cookie from start and sends it back on the callback
const browser = () => {
  const cookies: Record<string, string> = {};
  const res = {
    cookie: (name: string, value: string) => (cookies[name] = value),
    clearCookie: vi.fn(),
  };
  return { res, ctx: { req: { cookies }, res } as unknown as Context };
};

const signIn = async (
  service: LinkedSignInService,
  profileCode: string,
  userId?: string,
  tamper = async (state: string) => state
) => {
  const { res, ctx } = browser();
  const url = new URL(await service.start(GOOGLE, userId, res as never));
  const state = url.searchParams.get('state')!;
  return {
    state,
    ctx,
    result: await service.finish(GOOGLE, { code: profileCode, state: await tamper(state) }, ctx),
  };
};

describe('LinkedSignInService against Postgres and Redis', () => {
  it('creates a user on first sign-in, finds the same user next time, and starts remembered sessions', async () => {
    const { service, users, links, sessions, linkedUser } = await setup();

    expect((await signIn(service, code())).result).toEqual({ connecting: false });
    expect((await signIn(service, code({ email: 'changed@example.com' }))).result).toEqual({
      connecting: false,
    });

    expect(await users.count()).toBe(2);
    expect(await links.find()).toMatchObject([{ provider: GOOGLE, providerUserId: 'g-1' }]);
    expect(sessions.start).toHaveBeenCalledTimes(2);
    expect(sessions.start).toHaveBeenLastCalledWith(
      await linkedUser(),
      { remember: true },
      expect.anything()
    );
  });

  it('never links by email: an existing email must sign in with its password and connect', async () => {
    const { service, links, sessions } = await setup();

    // Upper case: Postgres compares emails case-insensitively here, as findByEmail asks
    const { result } = await signIn(service, code({ email: 'TAKEN@example.com' }));

    expect(result).toEqual({ connecting: false, error: ErrorCode.EMAIL_TAKEN_SIGN_IN_TO_LINK });
    expect(await links.count()).toBe(0);
    expect(sessions.start).not.toHaveBeenCalled();
  });

  it('keeps only a verified email: an unverified one is not stored, so it cannot clash or squat an address', async () => {
    const { service, users, linkedUser } = await setup();

    const { result } = await signIn(
      service,
      code({ email: 'taken@example.com', emailVerified: false })
    );

    expect(result).toEqual({ connecting: false });
    expect(await users.findOneByOrFail({ id: await linkedUser() })).toMatchObject({ email: null });
  });

  it('connects to the signed-in user without starting a session, but not a provider account linked elsewhere', async () => {
    const { service, links, sessions, passwordUserId } = await setup();

    expect(
      (await signIn(service, code({ email: 'taken@example.com' }), passwordUserId)).result
    ).toEqual({ connecting: true });
    expect(await links.find()).toMatchObject([{ userId: passwordUserId }]);
    expect(sessions.start).not.toHaveBeenCalled();

    expect((await signIn(service, code(), randomUUID())).result).toEqual({
      connecting: true,
      error: ErrorCode.LINKED_SIGN_IN_TAKEN,
    });
  });

  it('refuses a callback whose state is forged or replayed: GETDEL makes each flow single-use', async () => {
    const { service, sessions } = await setup();

    const forged = await signIn(service, code(), undefined, async () => 'attacker-state');
    expect(forged.result.error).toBe(ErrorCode.LINKED_SIGN_IN_FAILED);

    const { state, ctx } = await signIn(service, code());
    expect(await service.finish(GOOGLE, { code: code(), state }, ctx)).toMatchObject({
      error: ErrorCode.LINKED_SIGN_IN_FAILED,
    });
    expect(sessions.start).toHaveBeenCalledTimes(1);
  });

  it('reports a cancelled consent as a failure', async () => {
    const { service } = await setup();

    expect((await signIn(service, '')).result).toEqual({
      connecting: false,
      error: ErrorCode.LINKED_SIGN_IN_FAILED,
    });
  });

  it('creates no user when linking it fails: both happen in one transaction', async () => {
    const { service, users } = await setup();
    vi.spyOn(EntityManager.prototype, 'insert').mockRejectedValueOnce(new Error('insert failed'));

    expect((await signIn(service, code())).result.error).toBe(ErrorCode.SOMETHING_WENT_WRONG);
    expect(await users.count()).toBe(1);
  });

  it('sends a failed connect back to the account page, even when its flow is gone', async () => {
    const { service, passwordUserId } = await setup();

    const expired = await signIn(service, code(), passwordUserId, async (state) => {
      await backing.redis.flushdb();
      return state;
    });

    expect(expired.result).toEqual({ connecting: true, error: ErrorCode.LINKED_SIGN_IN_FAILED });
  });

  it('answers a second callback racing the first for the same provider account as if the link existed', async () => {
    const { service, links, passwordUserId } = await setup();
    // Both look for the link before either inserts, so both insert: Postgres' unique constraint refuses one (23505),
    // whose retry finds the link. Without the barrier the first usually inserts before the second looks
    const lookup = links.findOneBy.bind(links);
    const bothLooked = barrier();
    vi.spyOn(links, 'findOneBy').mockImplementation(async (where) => {
      const found = await lookup(where);
      await bothLooked();
      return found;
    });

    const [first, second] = await Promise.all([
      signIn(service, code(), passwordUserId),
      signIn(service, code(), passwordUserId),
    ]);

    expect([first.result, second.result]).toEqual([{ connecting: true }, { connecting: true }]);
    expect(await links.count()).toBe(1);
  });

  it('returns an unexpected failure during a connect to the account page', async () => {
    const { service, passwordUserId } = await setup();

    // The fake provider cannot parse this code: an error no rule expects
    const { result } = await signIn(service, 'not json', passwordUserId);

    expect(result).toEqual({ connecting: true, error: ErrorCode.SOMETHING_WENT_WRONG });
  });

  it("keeps the last way in when two disconnects race: the user's row lock makes them take turns", async () => {
    const { service, links, linkedUser } = await setup();
    await signIn(service, code());
    const userId = await linkedUser();
    await signIn(service, code({ email: null, providerUserId: 'g-2' }), userId);
    const [a, b] = await links.findBy({ userId });
    // Each disconnect waits, after counting the user's links, for the other to count too. Under the row lock the
    // second is still waiting for the lock, so the barrier times out and the first finishes alone; without the
    // lock both count two links, and both delete
    const count = EntityManager.prototype.find;
    const bothCounted = barrier();
    vi.spyOn(EntityManager.prototype, 'find').mockImplementation(async function (
      this: EntityManager,
      ...args: Parameters<typeof count>
    ) {
      const found = await count.apply(this, args);
      await bothCounted();
      return found;
    } as typeof count);

    const results = await Promise.allSettled([
      service.disconnect(a.id, userId),
      service.disconnect(b.id, userId),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await links.countBy({ userId })).toBe(1);
  });

  it('clears the state cookie with the attributes it was set with', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const { service } = await setup();

    const { ctx } = await signIn(service, code());
    vi.unstubAllEnvs();

    expect(ctx.res.clearCookie).toHaveBeenCalledWith(
      'tb_ls',
      expect.objectContaining({ path: '/auth', sameSite: 'lax', secure: true, httpOnly: true })
    );
  });

  it('keeps the last way to sign in', async () => {
    const { service, links, passwordUserId, linkedUser } = await setup();
    await signIn(service, code());
    await signIn(service, code({ email: null, providerUserId: 'g-2' }), passwordUserId);
    const onlyWayIn = await links.findOneByOrFail({ providerUserId: 'g-1' });
    const besidePassword = await links.findOneByOrFail({ providerUserId: 'g-2' });

    await expect(service.disconnect(onlyWayIn.id, await linkedUser())).rejects.toMatchObject({
      extensions: { code: ErrorCode.LAST_SIGN_IN_METHOD },
    });
    // Has a password, so the linked sign-in can go
    await service.disconnect(besidePassword.id, passwordUserId);
    expect(await links.find()).toMatchObject([{ id: onlyWayIn.id }]);
  });

  it('ends no session on disconnect: a provider account going away leaks no credential', async () => {
    const { service, sessions, links, passwordUserId } = await setup();
    await signIn(service, code({ email: null, providerUserId: 'g-2' }), passwordUserId);

    await service.disconnect((await links.findOneByOrFail({})).id, passwordUserId);

    expect(sessions.end).not.toHaveBeenCalled();
    expect(sessions.endOtherSessions).not.toHaveBeenCalled();
  });
});
