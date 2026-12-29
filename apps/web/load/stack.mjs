import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { bootstrap, dropDatabase } from '../../../packages/db/dist/bootstrap.js';
import { readAdminConfig, roleUrl } from '../../../packages/db/dist/config.js';
import { loadRootEnv } from '../../../packages/db/dist/env-file.js';
import { hashToken, newToken } from '../../../packages/db/dist/index.js';
import { migrate } from '../../../packages/db/dist/migrate.js';
import { seedDemo } from '../../../packages/db/dist/seed-demo.js';
import { seedList } from '../../../packages/db/dist/seed-list.js';

// A complete local installation for measurements: the built web app and the built worker on 127.0.0.1, with their own
// throwaway database (in the PostgreSQL of the dev stack) and their own file storage. The development database is never
// touched; database and files are gone afterwards. Needs `pnpm build` and the dev stack.

const WEB = fileURLToPath(new URL('..', import.meta.url));
const WORKER = fileURLToPath(new URL('../../worker', import.meta.url));
const MIGRATIONS = fileURLToPath(new URL('../../../packages/db/migrations', import.meta.url));
const pg = createRequire(new URL('../../../packages/db/package.json', import.meta.url))('pg');

/**
 * @param {{ port: number, list?: boolean, env?: Record<string, string> }} options `list`: fills the company with the
 *   invoices of the list seed.
 */
export async function startStack({ port, list = false, env = {} }) {
  loadRootEnv();
  const admin = readAdminConfig();
  // The format of packages/db test-support/throwaway.ts: a run that dies is cleaned up by the next test run.
  const database = `durchschlag_test_${Date.now().toString(36)}_${randomBytes(6).toString('hex')}`;
  const url = (role, password) => roleUrl(admin.adminUrl, role, password, database);
  const migratorUrl = url('durchschlag_migrator', admin.migratorPassword);
  const storage = mkdtempSync(join(tmpdir(), 'durchschlag-load-'));
  const children = [];

  const stop = async () => {
    for (const child of children) {
      if (child.exitCode !== null) continue;
      const gone = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await gone;
    }
    await dropDatabase(admin.adminUrl, database);
    rmSync(storage, { recursive: true, force: true });
  };

  try {
    await bootstrap({ ...admin, database });
    await migrate({ connectionString: migratorUrl, directory: MIGRATIONS });
    if (list) {
      await seedDemo(migratorUrl);
      await seedList(migratorUrl);
    }
    const settings = {
      ...process.env,
      DATABASE_URL: url('durchschlag_app', admin.appPassword),
      WORKER_DATABASE_URL: url('durchschlag_worker', admin.workerPassword),
      DURCHSCHLAG_STORAGE_DIR: storage,
      DURCHSCHLAG_UPLOADS: '1',
      FILE_URL_SECRET: randomBytes(32).toString('hex'),
      // Nothing leaves this machine: no AI, no Stripe, no mail, no heartbeat.
      AI_ENABLED: '0',
      ANTHROPIC_API_KEY: '',
      STRIPE_SECRET_KEY: '',
      STRIPE_WORKER_KEY: '',
      STRIPE_SETUP_KEY: '',
      STRIPE_WEBHOOK_SECRET: '',
      EMAIL_SENDER: '',
      WORKER_HEARTBEAT_URL: '',
      ...env,
    };
    const run = (cwd, args) => {
      const child = spawn(process.execPath, args, {
        cwd,
        env: settings,
        stdio: ['ignore', 'ignore', 'inherit'],
      });
      children.push(child);
    };
    const next = createRequire(join(WEB, 'package.json')).resolve('next/dist/bin/next');
    run(WEB, [next, 'start', '--hostname', '127.0.0.1', '--port', String(port)]);
    run(WORKER, ['dist/main.js']);

    const baseUrl = `http://127.0.0.1:${String(port)}`;
    for (let i = 0; ; i += 1) {
      const up = await fetch(`${baseUrl}/api/health/live`).then(
        (r) => r.ok,
        () => false,
      );
      if (up) break;
      if (i > 60) throw new Error('the web app did not start');
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return { baseUrl, migratorUrl, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** Runs one statement as the migrator. */
export async function sql(migratorUrl, text, values = []) {
  const client = new pg.Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    return await client.query(text, values);
  } finally {
    await client.end();
  }
}

/** A signed-in owner (fictitious) of the company. Returns the session secret for the cookie. */
export async function signIn(migratorUrl, tenantId, email = 'last@example.test') {
  const userId = randomUUID();
  const secret = newToken();
  await sql(migratorUrl, 'INSERT INTO users (id, email, tour_done_at) VALUES ($1, $2, now())', [
    userId,
    email,
  ]);
  await sql(
    migratorUrl,
    `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [tenantId, userId],
  );
  await sql(
    migratorUrl,
    `INSERT INTO sessions (id_hash, user_id, tenant_id, expires_at)
     VALUES ($1, $2, $3, now() + interval '1 hour')`,
    [hashToken(secret), userId, tenantId],
  );
  return { secret, userId };
}
