/** Settings that only bootstrap, migrations and tests need. The running application needs `DATABASE_URL` only. */
export interface AdminConfig {
  /** Superuser connection to the `postgres` database of the server (local container or CI service). */
  readonly adminUrl: string;
  readonly migratorPassword: string;
  readonly appPassword: string;
  readonly workerPassword: string;
}

const REQUIRED = [
  'DB_ADMIN_URL',
  'DB_MIGRATOR_PASSWORD',
  'DB_APP_PASSWORD',
  'DB_WORKER_PASSWORD',
] as const;

/** Reads the admin settings. The error names the missing keys, never any value. */
export function readAdminConfig(env: NodeJS.ProcessEnv = process.env): AdminConfig {
  const missing = REQUIRED.filter((key) => !env[key]);
  if (missing.length > 0) {
    throw new Error(
      `Missing database settings: ${missing.join(', ')}. Start the local database and set them in the root .env ` +
        '(see packages/db/README.md), or provide them in CI.',
    );
  }
  return {
    adminUrl: env['DB_ADMIN_URL'] ?? '',
    migratorPassword: env['DB_MIGRATOR_PASSWORD'] ?? '',
    appPassword: env['DB_APP_PASSWORD'] ?? '',
    workerPassword: env['DB_WORKER_PASSWORD'] ?? '',
  };
}

/** Same server as `adminUrl`, but another role, password and database. */
export function roleUrl(
  adminUrl: string,
  role: string,
  password: string,
  database: string,
): string {
  const url = new URL(adminUrl);
  url.username = role;
  url.password = password;
  url.pathname = `/${database}`;
  return url.toString();
}
