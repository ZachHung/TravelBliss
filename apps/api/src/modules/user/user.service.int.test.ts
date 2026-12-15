import { useBackingServices } from '@integration/backing-services';
import { barrier } from '@integration/barrier';
import { UpdateQueryBuilder } from 'typeorm';
import { ErrorCode } from '@/core/shared/error-code';
import { LIMITS, RateLimiter } from '@/modules/rate-limit/rate-limiter';
import { hashPassword, passwordMatches } from './password';
import { User } from './user.entity';
import { UserService } from './user.service';

const backing = useBackingServices();
afterEach(() => vi.restoreAllMocks());

// Built at runtime: secret scanners flag password-like literals, even in tests
const first = 'f'.repeat(9);
const second = 's'.repeat(9);

const setup = async () => {
  const users = backing.dataSource.getRepository(User);
  const service = new UserService(users, new RateLimiter(backing.redis));
  const linkedOnly = await service.createWithoutPassword({
    fullName: 'An',
    email: 'an@example.com',
  });
  return { users, service, linkedOnly };
};

describe('UserService against Postgres', () => {
  it('setPassword: of two concurrent calls only one sets it, as one conditional UPDATE', async () => {
    const { users, service, linkedOnly } = await setup();
    // Both reach their UPDATE before either runs it, so any read-then-write version would let both through
    const update = UpdateQueryBuilder.prototype.execute;
    const bothReady = barrier();
    vi.spyOn(UpdateQueryBuilder.prototype, 'execute').mockImplementation(async function (
      this: UpdateQueryBuilder<User>
    ) {
      await bothReady();
      return update.call(this);
    });

    const results = await Promise.allSettled([
      service.setPassword(first, linkedOnly.id),
      service.setPassword(second, linkedOnly.id),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { extensions: { code: ErrorCode.PASSWORD_ALREADY_SET } },
    });
    // The stored password is the winner's, not overwritten by the loser
    const stored = await users.findOneByOrFail({ id: linkedOnly.id });
    const winner = results[0].status === 'fulfilled' ? first : second;
    expect(await passwordMatches(stored, winner)).toBe(true);
  });

  it('setPassword refuses an unknown user as not found', async () => {
    const { service } = await setup();

    await expect(
      service.setPassword(first, '00000000-0000-0000-0000-000000000000')
    ).rejects.toMatchObject({ extensions: { code: ErrorCode.USER_NOT_FOUND } });
  });

  it("editInfo moves updatedAt forward, and names the taken column from Postgres' unique violation", async () => {
    const { users, service, linkedOnly } = await setup();
    const other = await service.createWithoutPassword({ fullName: 'Bo', email: 'bo@example.com' });
    const before = (await users.findOneByOrFail({ id: linkedOnly.id })).updatedAt;

    const edited = await service.editInfo({ fullName: 'An Nguyen' }, linkedOnly.id);

    expect(edited.updatedAt.getTime()).toBeGreaterThan(before.getTime());
    await expect(service.editInfo({ email: 'an@example.com' }, other.id)).rejects.toMatchObject({
      extensions: { code: ErrorCode.USER_EXISTED, where: 'email' },
    });
  });
});

// Real Redis: the counts live there, keyed by the account the sign-in found
describe('UserService sign-in limits against Redis', () => {
  const withPassword = async () => {
    const { users, service } = await setup();
    await users.save({
      fullName: 'Bo',
      username: 'bo',
      email: 'bo@example.com',
      phoneNumber: '+84901234567',
      password: await hashPassword(first),
    });
    const attempt = (usernameOrEmailOrPhone: string, ip: string, password = second) =>
      service.authenticate({ usernameOrEmailOrPhone, password }, ip);
    return attempt;
  };
  const tooMany = { extensions: { code: ErrorCode.TOO_MANY_ATTEMPTS } };

  it("counts one account however it's named: username, email and phone share one count", async () => {
    const attempt = await withPassword();
    const names = ['bo', 'bo@example.com', '+84901234567'];
    for (let n = 0; n < LIMITS.signInPerAccountPerIp.max; n++) {
      await expect(attempt(names[n % 3], '203.0.113.1')).rejects.toMatchObject({
        extensions: { code: ErrorCode.WRONG_PASSWORD },
      });
    }

    await expect(attempt('bo', '203.0.113.1', first)).rejects.toMatchObject(tooMany);
  });

  it("doesn't let a guesser on one IP lock the account's owner out from another", async () => {
    const attempt = await withPassword();
    for (let n = 0; n < LIMITS.signInPerAccountPerIp.max; n++) {
      await attempt('bo', '203.0.113.1').catch(() => {});
    }
    await expect(attempt('bo', '203.0.113.1')).rejects.toMatchObject(tooMany);

    await expect(attempt('bo', '198.51.100.1', first)).resolves.toMatchObject({ username: 'bo' });
  });

  it('still limits one account when the guesses come from many IPs', async () => {
    const { service } = await setup();
    const attempt = (ip: string) =>
      service.authenticate({ usernameOrEmailOrPhone: 'Ghost', password: second }, ip);
    for (let n = 0; n < LIMITS.signInPerAccount.max; n++) {
      await expect(attempt(`10.0.${n >> 8}.${n & 255}`)).rejects.toMatchObject({
        extensions: { code: ErrorCode.USER_NOT_FOUND },
      });
    }

    await expect(attempt('198.51.100.1')).rejects.toMatchObject(tooMany);
  });

  it('counts an unknown account by a short key, however long the text typed', async () => {
    const { service } = await setup();
    const typed = 'x'.repeat(100_000);
    await expect(
      service.authenticate({ usernameOrEmailOrPhone: typed, password: second }, '203.0.113.1')
    ).rejects.toMatchObject({ extensions: { code: ErrorCode.USER_NOT_FOUND } });

    const keys = await backing.redis.keys('rateLimit:*');
    expect(keys).toHaveLength(2);
    for (const key of keys) {
      expect(key.length).toBeLessThan(200);
    }
  });
});
