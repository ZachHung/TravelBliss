import { useBackingServices } from '@integration/backing-services';
import { barrier } from '@integration/barrier';
import { UpdateQueryBuilder } from 'typeorm';
import { ErrorCode } from '@/core/shared/error-code';
import { passwordMatches } from './password';
import { User } from './user.entity';
import { UserService } from './user.service';

const backing = useBackingServices();
afterEach(() => vi.restoreAllMocks());

// Built at runtime: secret scanners flag password-like literals, even in tests
const first = 'f'.repeat(9);
const second = 's'.repeat(9);

const setup = async () => {
  const users = backing.dataSource.getRepository(User);
  const service = new UserService(users);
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
