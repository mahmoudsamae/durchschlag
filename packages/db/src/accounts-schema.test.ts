import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import pg from 'pg';
import { afterAll, describe, expect, inject, it } from 'vitest';

import { bootstrap, dropDatabase } from './bootstrap.js';
import { roleUrl } from './config.js';
import { migrate } from './migrate.js';
import { createMailDb } from './outbox.js';
import { MIGRATOR_ROLE } from './roles.js';
import { DEMO_TENANT_ID, DEMO_USER_ID, seedDemo } from './seed-demo.js';
import { createDb } from './db.js';
import { MIGRATIONS_DIR } from './test-support/global-setup.js';
import { asRole, sqlState } from './test-support/seed.js';
import { throwawayName } from './test-support/throwaway.js';

// What the account tables and functions expose to the runtime roles (ADR-0016), and the foreign key of memberships.
const env = inject('db');
const app = createDb(env.appUrl);
const worker = createMailDb(env.workerUrl);
afterAll(async () => {
  await app.close();
  await worker.close();
});

const GLOBAL_TABLES = ['users', 'login_tokens', 'sessions', 'rate_limits', 'email_outbox'] as const;
const SOME_COLUMN: Record<(typeof GLOBAL_TABLES)[number], string> = {
  users: 'email',
  login_tokens: 'email',
  sessions: 'user_id',
  rate_limits: 'hits',
  email_outbox: 'email',
};
const asApp = (sql: string) => sqlState(app.withAnonymous((tx) => tx.query(sql)));

describe('the account tables are closed to the runtime roles', () => {
  it.each(GLOBAL_TABLES)('the app role has no privilege on %s', async (table) => {
    for (const sql of [
      `SELECT * FROM ${table}`,
      `INSERT INTO ${table} DEFAULT VALUES`,
      `UPDATE ${table} SET ${SOME_COLUMN[table]} = ${SOME_COLUMN[table]}`,
      `DELETE FROM ${table}`,
      `TRUNCATE ${table}`,
    ]) {
      expect(await asApp(sql), sql).toBe('42501');
    }
  });

  it.each(GLOBAL_TABLES)('the worker role has no privilege on %s', async (table) => {
    const state = await sqlState(asRole(env.workerUrl, `SELECT * FROM ${table}`));
    expect(state).toBe('42501');
  });

  it('the app role cannot read the token hash of an invitation, only the columns it needs', async () => {
    expect(await asApp('SELECT token_hash FROM invites')).toBe('42501');
    expect(await asApp('SELECT id, email, role FROM invites')).toBe('no error');
    expect(
      await asApp(
        `INSERT INTO invites (tenant_id, email, role, invited_by, expires_at) VALUES (gen_random_uuid(), 'x@example.test', 'member', gen_random_uuid(), now())`,
      ),
    ).toBe('42501');
  });

  it('has row level security enabled AND forced on every table of the schema', async () => {
    const rows = await asRole<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      env.migratorUrl,
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname <> 'schema_migrations'`,
    );
    expect(rows.rowCount).toBeGreaterThanOrEqual(GLOBAL_TABLES.length + 2);
    const bad = rows.rows
      .filter((r) => !r.relrowsecurity || !r.relforcerowsecurity)
      .map((r) => r.relname);
    expect(bad).toEqual([]);
    const names = rows.rows.map((r) => r.relname);
    for (const t of [...GLOBAL_TABLES, 'invites', 'tenant_master_data', 'master_data_audit'])
      expect(names).toContain(t);
  });
});

describe('the account functions', () => {
  it('are executable by nobody by default (no grant to PUBLIC), in both schemas', async () => {
    const rows = await asRole<{ proname: string }>(
      env.migratorUrl,
      `SELECT p.proname FROM pg_proc p
        WHERE p.pronamespace IN ('auth'::regnamespace, 'ops'::regnamespace) AND EXISTS (
          SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0)`,
    );
    expect(rows.rows).toEqual([]);
  });

  it('every SECURITY DEFINER function pins an empty search_path and belongs to the migrator', async () => {
    const rows = await asRole<{ fn: string; owner: string; config: string[] | null }>(
      env.migratorUrl,
      `SELECT p.pronamespace::regnamespace || '.' || p.proname AS fn, pg_get_userbyid(p.proowner) AS owner, p.proconfig AS config
         FROM pg_proc p WHERE p.prosecdef AND p.pronamespace IN ('auth'::regnamespace, 'app'::regnamespace, 'ops'::regnamespace)`,
    );
    expect(rows.rowCount).toBeGreaterThan(20);
    const bad = rows.rows.filter(
      (r) =>
        r.owner !== MIGRATOR_ROLE || !(r.config ?? []).some((c) => /^search_path=("")?$/.test(c)),
    );
    expect(bad.map((r) => r.fn)).toEqual([]);
  });

  it('the app role cannot call the worker’s functions, and the worker cannot call the app’s', async () => {
    for (const sql of [
      `SELECT auth.claim_emails('x', 1, 1)`,
      `SELECT auth.purge_expired(1)`,
      `SELECT auth.complete_email(gen_random_uuid(), 'x')`,
    ]) {
      expect(await asApp(sql), sql).toBe('42501');
    }
    for (const sql of [
      `SELECT auth.sign_in('\\x00'::bytea, 'a@b.test', '\\x00'::bytea, 1)`,
      `SELECT auth.resolve_session('\\x00'::bytea, 1)`,
      `SELECT auth.request_login('a@b.test', NULL, 'e', 'i', 1, 1, 1)`,
      `SELECT auth.create_invite('a@b.test', 'member', NULL)`,
      `SELECT auth.hit('x', 1, 1)`,
    ]) {
      expect(await sqlState(asRole(env.workerUrl, sql)), sql).toBe('42501');
    }
  });

  it('the app role cannot call the internal rate-limit counter directly', async () => {
    expect(await asApp(`SELECT auth.hit('x', 1, 1)`)).toBe('42501');
  });

  it('there is no function that creates a session for a given user id', async () => {
    const rows = await asRole<{ proname: string; args: string }>(
      env.migratorUrl,
      `SELECT p.proname, pg_get_function_arguments(p.oid) AS args FROM pg_proc p
        WHERE p.pronamespace = 'auth'::regnamespace AND has_function_privilege('durchschlag_app', p.oid, 'EXECUTE')`,
    );
    // Whatever the app role may call: none takes a user id as an argument.
    for (const r of rows.rows) expect(r.args, r.proname).not.toMatch(/p_user\b|user_id/);
  });
});

describe('memberships.user_id references users', () => {
  it('is validated on a fresh database', async () => {
    const r = await asRole<{ convalidated: boolean }>(
      env.migratorUrl,
      `SELECT convalidated FROM pg_constraint WHERE conname = 'memberships_user_fk'`,
    );
    expect(r.rows).toEqual([{ convalidated: true }]);
  });

  it('a membership for a user that does not exist is refused', async () => {
    const tenant = await asRole<{ id: string }>(
      env.migratorUrl,
      `INSERT INTO tenants (name) VALUES ('FK GmbH') RETURNING id`,
    );
    expect(
      await sqlState(
        asRole(
          env.migratorUrl,
          `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, gen_random_uuid(), 'owner')`,
          [tenant.rows[0]?.id],
        ),
      ),
    ).toBe('23503');
  });
});

describe('upgrading a development database that already has the demo membership', () => {
  async function upgradedDatabase(): Promise<{ url: string; cleanup: () => Promise<void> }> {
    const database = throwawayName('mig');
    await bootstrap({
      adminUrl: env.adminUrl,
      database,
      migratorPassword: env.migratorPassword,
      appPassword: env.appPassword,
      workerPassword: env.workerPassword,
    });
    const url = roleUrl(env.adminUrl, MIGRATOR_ROLE, env.migratorPassword, database);
    const dir = await mkdtemp(join(tmpdir(), 'durchschlag-upgrade-'));
    for (const file of (await readdir(MIGRATIONS_DIR)).filter((f) => f < '0008'))
      await cp(join(MIGRATIONS_DIR, file), join(dir, file));
    await migrate({ connectionString: url, directory: dir });
    return {
      url,
      cleanup: async () => {
        await rm(dir, { recursive: true, force: true });
        await dropDatabase(env.adminUrl, database);
      },
    };
  }

  const fkValid = async (url: string) => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      return (
        await client.query<{ convalidated: boolean }>(
          `SELECT convalidated FROM pg_constraint WHERE conname = 'memberships_user_fk'`,
        )
      ).rows[0]?.convalidated;
    } finally {
      await client.end();
    }
  };

  it('keeps the constraint NOT VALID at migration time, and `seed-demo` validates it', async () => {
    const { url, cleanup } = await upgradedDatabase();
    try {
      await asRole(url, `INSERT INTO tenants (id, name) VALUES ($1, 'Demo')`, [DEMO_TENANT_ID]);
      await asRole(
        url,
        `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'owner')`,
        [DEMO_TENANT_ID, DEMO_USER_ID],
      );
      await migrate({ connectionString: url, directory: MIGRATIONS_DIR });
      expect(await fkValid(url)).toBe(false);
      // New rows are checked even while the constraint is not validated.
      expect(
        await sqlState(
          asRole(
            url,
            `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, gen_random_uuid(), 'member')`,
            [DEMO_TENANT_ID],
          ),
        ),
      ).toBe('23503');
      await seedDemo(url);
      expect(await fkValid(url)).toBe(true);
      await seedDemo(url); // idempotent
      expect(await fkValid(url)).toBe(true);
    } finally {
      await cleanup();
    }
  });

  it('`seed-demo` fails loudly, and changes nothing, when another row is still orphaned', async () => {
    const { url, cleanup } = await upgradedDatabase();
    try {
      await asRole(url, `INSERT INTO tenants (id, name) VALUES ($1, 'Demo')`, [DEMO_TENANT_ID]);
      await asRole(
        url,
        `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, gen_random_uuid(), 'owner')`,
        [DEMO_TENANT_ID],
      );
      await migrate({ connectionString: url, directory: MIGRATIONS_DIR });
      await expect(seedDemo(url)).rejects.toMatchObject({ code: '23503' });
      expect(await fkValid(url)).toBe(false);
      const users = await asRole(url, 'SELECT 1 FROM users');
      expect(users.rowCount).toBe(0);
    } finally {
      await cleanup();
    }
  });
});
