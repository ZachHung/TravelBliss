import dayjs from 'dayjs';
import { hash } from 'bcrypt';
import { validate } from 'class-validator';
import { ErrorCode } from '@/core/shared/error-code';
import { User } from './user.entity';
import { EditInfoInput } from './user.input';
import { UserService } from './user.service';

const setup = async () => {
  const user = { id: 'u1', username: 'x', password: await hash('secret123', 4) } as User;
  const repo = {
    findOneBy: async (where: Partial<User> | Partial<User>[]) =>
      [where]
        .flat()
        .some((cond) =>
          Object.entries(cond).every(([key, value]) => user[key as keyof User] === value)
        )
        ? user
        : null,
    save: vi.fn(),
  };
  const service = new UserService(repo as never);
  return { repo, service };
};

describe('UserService', () => {
  it('findByLogin finds the user by username, or nothing for an unknown one', async () => {
    const { service } = await setup();

    expect(await service.findByLogin('x')).toMatchObject({ id: 'u1' });
    expect(await service.findByLogin('nobody')).toBeNull();
  });

  it('turns a database unique violation into USER_EXISTED with the column', async () => {
    const { service, repo } = await setup();
    repo.findOneBy = async () => null;
    repo.save.mockRejectedValue({
      driverError: { code: '23505', detail: 'Key ("phoneNumber")=(0912345678) already exists.' },
    });

    await expect(
      service.register({
        username: 'a',
        email: 'a@b.c',
        phoneNumber: '1',
        password: 'secret123',
      } as never)
    ).rejects.toMatchObject({
      extensions: { code: ErrorCode.USER_EXISTED, where: 'phoneNumber' },
    });
  });
});

describe('UserService without a password', () => {
  const setupLinkedOnly = () => {
    const user = { id: 'u2', username: 'g', email: 'g@example.com', password: null } as User;
    const repo = {
      findOneBy: async () => user,
      save: vi.fn(async (row: Partial<User>) => row),
      createQueryBuilder: () => {
        throw new Error('not reached');
      },
    };
    return { user, repo, service: new UserService(repo as never) };
  };

  it('creates a user with a unique username from the email, or the name without one', async () => {
    const { service } = setupLinkedOnly();

    const fromEmail = await service.createWithoutPassword({
      fullName: 'An',
      email: 'An.Nguyen@x.com',
    });
    const fromName = await service.createWithoutPassword({ fullName: 'Bảo Trần', email: null });

    expect(fromEmail.username).toMatch(/^annguyen[0-9a-f]{6}$/);
    expect(fromName.username).toMatch(/^botrn[0-9a-f]{6}$/);
    expect(fromName).not.toHaveProperty('password');
  });
});

describe('User', () => {
  it('age counts only full years', () => {
    const user = Object.assign(new User(), {
      birthday: dayjs().subtract(25, 'year').add(1, 'day').toDate(),
    });
    expect(user.age()).toBe(24);
  });
});

describe('EditInfoInput', () => {
  it('accepts a partial update', async () => {
    const input = Object.assign(new EditInfoInput(), { fullName: 'An Nguyen' });
    expect(await validate(input)).toEqual([]);
  });
});
