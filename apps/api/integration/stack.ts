import { execSync } from 'node:child_process';
import { resolve } from 'node:path';

/**
 * The integration tests' own Postgres + Redis: e2e's compose file and dummy values (.env.e2e) under a project of its
 * own, so its containers and data are never e2e's or dev's. It shares e2e's host ports, so the two can't run at the
 * same moment on one machine: compose then fails on the port.
 */
const compose =
  'docker compose -p travelbliss-integration --env-file .env.e2e -f apps/api/infra/docker-compose.yml';
const repoRoot = resolve(__dirname, '../../..');
const run = (args: string) => execSync(`${compose} ${args}`, { cwd: repoRoot, stdio: 'inherit' });

/**
 * vitest globalSetup: starts the stack, waits for both healthchecks, and builds the schema with the real migrations,
 * as `pnpm e2e` does (NODE_ENV=e2e reads the same .env.e2e). The returned teardown removes the stack, data too.
 */
export default function setup() {
  run('up -d --wait db cache');
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- pnpm from PATH, as every package script runs it
  execSync('pnpm migration:up', {
    cwd: resolve(__dirname, '..'),
    env: { ...process.env, NODE_ENV: 'e2e' },
    stdio: 'inherit',
  });
  return () => run('down -v --remove-orphans');
}
