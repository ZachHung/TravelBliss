import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { env, postgresEnv } from '@/config/env';
import { LinkedSignIn } from '@/modules/linked-sign-in/linked-sign-in.entity';
import { User } from '@/modules/user/user.entity';

/**
 * The real Postgres and Redis of the integration stack (stack.ts), for one test file: connected once, and emptied
 * before each test so no test sees another's rows or keys. Integration files run one at a time.
 */
export const useBackingServices = () => {
  const services = {} as { dataSource: DataSource; redis: Redis };

  beforeAll(async () => {
    const settings = postgresEnv();
    services.dataSource = await new DataSource({
      type: 'postgres',
      host: settings.API_POSTGRES_HOST,
      port: settings.API_POSTGRES_PORT,
      username: settings.API_POSTGRES_USER,
      password: settings.API_POSTGRES_PASSWORD,
      database: settings.API_POSTGRES_DB,
      // The schema is the real migrations', run once by stack.ts
      entities: [User, LinkedSignIn],
    }).initialize();
    services.redis = new Redis(env().API_REDIS_URI);
  });

  beforeEach(async () => {
    await services.redis.flushdb();
    await services.dataSource.query('TRUNCATE "user", "linked_sign_in" CASCADE');
  });

  afterAll(async () => {
    await services.redis?.quit();
    await services.dataSource?.destroy();
  });

  return services;
};
