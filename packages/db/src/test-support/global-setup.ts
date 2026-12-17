import { fileURLToPath } from 'node:url';

import type { TestProject } from 'vitest/node';

import { bootstrap, dropDatabase } from '../bootstrap.js';
import { readAdminConfig, roleUrl } from '../config.js';
import { migrate } from '../migrate.js';
import { APP_ROLE, MIGRATOR_ROLE, WORKER_ROLE } from '../roles.js';
import { loadRootEnv } from './env.js';
import { dropStaleThrowaways, throwawayName } from './throwaway.js';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));

export interface TestDatabase {
  database: string;
  adminUrl: string;
  migratorUrl: string;
  appUrl: string;
  workerUrl: string;
  migratorPassword: string;
  appPassword: string;
  workerPassword: string;
}

/**
 * One throwaway database per test run: created, migrated with the real migrations, dropped at the end.
 * Without database settings this FAILS with a clear message; the tests never silently skip.
 * First, throwaway databases of earlier runs that never reached their teardown (older than an hour) are dropped.
 * Only names of the throwaway format are touched (throwaway.ts), never the development database.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  loadRootEnv();
  const config = readAdminConfig();
  await dropStaleThrowaways(config.adminUrl);
  const database = throwawayName('test');
  await bootstrap({ ...config, database });
  const migratorUrl = roleUrl(config.adminUrl, MIGRATOR_ROLE, config.migratorPassword, database);
  await migrate({ connectionString: migratorUrl, directory: MIGRATIONS_DIR });
  project.provide('db', {
    database,
    adminUrl: config.adminUrl,
    migratorUrl,
    appUrl: roleUrl(config.adminUrl, APP_ROLE, config.appPassword, database),
    workerUrl: roleUrl(config.adminUrl, WORKER_ROLE, config.workerPassword, database),
    migratorPassword: config.migratorPassword,
    appPassword: config.appPassword,
    workerPassword: config.workerPassword,
  });
  return async () => {
    await dropDatabase(config.adminUrl, database);
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    db: TestDatabase;
  }
}
