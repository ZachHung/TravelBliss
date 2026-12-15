import { createHash, randomBytes } from 'crypto';
import { Raw, type EntityManager, type Repository } from 'typeorm';
import { InjectRepository } from '@/core/module';
import { uniqueViolation } from '@/core/shared/unique-violation';
import { clientKey, LIMITS, RateLimiter } from '@/modules/rate-limit/rate-limiter';
import { Inject, Injectable } from '@/types/inversify';
import { mutationReturn } from '@/utils/helpers';
import { hashPassword, passwordMatches } from './password';
import { User } from './user.entity';
import {
  PasswordAlreadySetException,
  UserExistException,
  UserNotFoundException,
  WrongPassException,
} from './user.exception';
import { LoginInput, RegisterInput } from './user.input';

@Injectable()
export class UserService {
  constructor(
    @InjectRepository(User) private readonly userRepository: Repository<User>,
    @Inject(RateLimiter) private readonly limiter: RateLimiter
  ) {}

  public async findById(id: string): Promise<User> {
    const user = await this.userRepository.findOneBy({ id });
    if (!user) {
      throw new UserNotFoundException();
    }
    return user;
  }

  /** Case-insensitive: providers and people type the same address in different cases. */
  public async findByEmail(email: string): Promise<User | null> {
    return this.userRepository.findOneBy({
      email: Raw((column) => `LOWER(${column}) = LOWER(:email)`, { email }),
    });
  }

  public async register(input: RegisterInput): Promise<User> {
    // Cheap checks first, so taken names do not cost a bcrypt hash.
    for (const column of ['username', 'email', 'phoneNumber'] as const) {
      if (await this.userRepository.findOneBy({ [column]: input[column] })) {
        throw new UserExistException(column);
      }
    }

    const hashedPassword = await hashPassword(input.password);

    try {
      return await this.userRepository.save({ ...input, password: hashedPassword });
    } catch (error) {
      throw this.toUserExist(error);
    }
  }

  /**
   * Checks the credentials and returns the user; signing in is CredentialService.signIn. Attempts are limited per
   * account (LIMITS) before the password is checked, so a guess over the limit is never compared.
   */
  public async authenticate(
    { password, usernameOrEmailOrPhone }: LoginInput,
    ip: string | undefined
  ): Promise<User> {
    const user = await this.userRepository.findOneBy([
      { username: usernameOrEmailOrPhone },
      { email: usernameOrEmailOrPhone },
      { phoneNumber: usernameOrEmailOrPhone },
    ]);

    // By the account found, so its username, email and phone share one count; an unknown one by a hash of what was
    // typed, which has no length limit, so a huge string can't make a huge Redis key
    const account =
      user?.id ??
      createHash('sha256').update(usernameOrEmailOrPhone.trim().toLowerCase()).digest('hex');
    await this.limiter.hit(LIMITS.signInPerAccountPerIp, `${account}:${clientKey(ip)}`);
    await this.limiter.hit(LIMITS.signInPerAccount, account);

    if (!user) {
      throw new UserNotFoundException();
    }
    if (!(await passwordMatches(user, password))) {
      throw new WrongPassException();
    }
    return user;
  }

  public async getAll(): Promise<User[]> {
    const userList = await this.userRepository.find();
    return userList;
  }

  public async editInfo(input: Partial<User>, userId: string): Promise<User> {
    // GraphQL nullable inputs arrive as null; writing null would break NOT NULL columns.
    const changes = Object.fromEntries(Object.entries(input).filter(([, value]) => value != null));
    if (!Object.keys(changes).length) {
      return this.findById(userId);
    }

    try {
      return await mutationReturn<User>(
        // User query builder because of issue https://github.com/typeorm/typeorm/issues/2415
        this.userRepository
          .createQueryBuilder()
          .update(User)
          .set(changes) // updatedAt is set by @UpdateDateColumn
          .where('id = :id ', { id: userId })
          .returning('*')
          .execute()
      );
    } catch (error) {
      throw this.toUserExist(error);
    }
  }

  /** Replaces the password. Storage only: a password change is CredentialService.changePassword, which ends sessions. */
  public async writePassword(password: string, userId: string): Promise<User> {
    return this.editInfo({ password: await hashPassword(password) }, userId);
  }

  /** A first password for a user who joined through a linked sign-in; changing one goes through writePassword. */
  public async setPassword(password: string, userId: string): Promise<User> {
    const hashed = await hashPassword(password);
    // One conditional UPDATE, not read-then-write: of two concurrent calls only the first finds no password
    const result = await this.userRepository
      .createQueryBuilder()
      .update(User)
      .set({ password: hashed }) // updatedAt is set by @UpdateDateColumn
      .where('id = :id AND password IS NULL', { id: userId })
      .returning('*')
      .execute();
    if (!result.affected) {
      await this.findById(userId); // UserNotFoundException for an unknown user
      throw new PasswordAlreadySetException();
    }
    return result.raw[0];
  }

  /**
   * A user with no password, phone or birthday, as a linked sign-in creates one. Pass `manager` to create it inside
   * the caller's transaction.
   */
  public async createWithoutPassword(
    { fullName, email }: { fullName: string; email: string | null },
    manager?: EntityManager
  ): Promise<User> {
    // Usernames are unique and the provider has none: a readable stem plus a random suffix
    const stem =
      (email?.split('@')[0] ?? fullName).toLowerCase().replace(/[^a-z0-9]+/g, '') || 'user';
    try {
      return await (manager?.getRepository(User) ?? this.userRepository).save({
        fullName,
        email,
        username: `${stem}${randomBytes(3).toString('hex')}`,
      });
    } catch (error) {
      throw this.toUserExist(error);
    }
  }

  // Postgres unique violation (23505) -> the same error the pre-check gives, with the column name.
  private toUserExist(error: unknown): unknown {
    const violation = uniqueViolation(error);
    if (!violation) {
      return error;
    }
    return new UserExistException(
      /Key \("?(\w+)"?\)/.exec(violation.detail ?? '')?.[1] as keyof User
    );
  }
}
