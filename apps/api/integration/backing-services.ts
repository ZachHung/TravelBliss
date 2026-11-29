import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { env, postgresEnv } from '@/config/env';
import { modules } from '@/modules';

// Every module's entities, from the list the app itself loads: a new entity is registered here with no edit
const entities = modules.flatMap((module) => module.entities ?? []);

// Every table the migrations made except their own bookkeeping, read from the live schema: a new table is emptied too
const EMPTY_EVERY_TABLE = `
  DO $$ BEGIN
    EXECUTE (SELECT 'TRUNCATE ' || string_agg(format('%I', tablename), ', ') || ' CASCADE'
             FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'migrations');
  END $$`;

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
      entities,
    }).initialize();
    services.redis = new Redis(env().API_REDIS_URI);
  });

  beforeEach(async () => {
    await services.redis.flushdb();
    await services.dataSource.query(EMPTY_EVERY_TABLE);
  });

  afterAll(async () => {
    await services.redis?.quit();
    await services.dataSource?.destroy();
  });

  return services;
};
