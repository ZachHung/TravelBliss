import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

// After vitest.setup.ts: the same fixed values, except where Postgres and Redis are, which stack.ts starts from
// e2e's dummy values. Read from that file, so the two never disagree.
const stack = parseEnv(readFileSync(resolve(__dirname, '../../../.env.e2e'), 'utf8'));
for (const name of [
  'API_POSTGRES_HOST',
  'API_POSTGRES_PORT',
  'API_POSTGRES_USER',
  'API_POSTGRES_PASSWORD',
  'API_POSTGRES_DB',
  'API_REDIS_URI',
]) {
  const value = stack[name];
  // Unset would become the string "undefined", and fail later as a confusing connection error
  if (value === undefined) {
    throw new Error(`${name} is missing from .env.e2e`);
  }
  process.env[name] = value;
}
