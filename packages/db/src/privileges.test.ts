import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { createDb } from './db.js';
import { APP_ROLE, MIGRATOR_ROLE } from './roles.js';
import { asRole, seedWorld, sqlState, TABLES, type World } from './test-support/seed.js';

// What the runtime role durchschlag_app must NOT be able to do (ADR-0008).
const env = inject('db');
const db = createDb(env.appUrl);
let w: World;

beforeAll(async () => {
  w = await seedWorld(env.migratorUrl);
});
afterAll(async () => {
  await db.close();
});

/** Runs a statement as the app role INSIDE a valid tenant context, so a refusal is not caused by missing context. */
const asApp = (sql: string) =>
  sqlState(db.withTenant({ tenantId: w.tenantA, userId: w.ownerA }, (tx) => tx.query(sql)));

describe('role attributes', () => {
  it('the app role is not superuser, cannot bypass RLS, create roles or databases, and inherits nothing', async () => {
    const r = await asRole<Record<string, boolean>>(
      env.adminUrl,
      `SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolinherit, rolreplication
         FROM pg_roles WHERE rolname = $1`,
      [APP_ROLE],
    );
    expect(r.rows[0]).toEqual({
      rolsuper: false,
      rolbypassrls: false,
      rolcreaterole: false,
      rolcreatedb: false,
      rolinherit: false,
      rolreplication: false,
    });
  });

  it('the app role is a member of no role and owns no table', async () => {
    const member = await asRole(
      env.adminUrl,
      `SELECT 1 FROM pg_auth_members m JOIN pg_roles u ON u.oid = m.member WHERE u.rolname = $1`,
      [APP_ROLE],
    );
    expect(member.rowCount).toBe(0);
    const owned = await asRole(
      env.migratorUrl,
      `SELECT c.relname FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
        WHERE r.rolname = $1 AND c.relnamespace = 'public'::regnamespace`,
      [APP_ROLE],
    );
    expect(owned.rows).toEqual([]);
  });
});

describe('the app role cannot escape row level security', () => {
  it('cannot disable RLS (only the owner may alter a table)', async () => {
    expect(await asApp('ALTER TABLE invoices DISABLE ROW LEVEL SECURITY')).toBe('42501');
    expect(await asApp('ALTER TABLE invoices NO FORCE ROW LEVEL SECURITY')).toBe('42501');
  });

  it('cannot SET ROLE to the migrator', async () => {
    expect(await asApp(`SET ROLE ${MIGRATOR_ROLE}`)).toBe('42501');
  });

  it('cannot read pg_authid (password hashes)', async () => {
    expect(await asApp('SELECT rolname, rolpassword FROM pg_authid')).toBe('42501');
  });

  it('cannot switch row security off: the query is refused instead of returning all rows', async () => {
    const state = await sqlState(
      db.withTenant({ tenantId: w.tenantA, userId: w.ownerA }, async (tx) => {
        await tx.query('SET LOCAL row_security = off');
        return tx.query('SELECT * FROM invoices');
      }),
    );
    expect(state).toBe('42501');
  });

  it('cannot truncate, drop, or create tables, and cannot read the migration ledger', async () => {
    expect(await asApp('TRUNCATE invoices')).toBe('42501');
    expect(await asApp('DROP TABLE customers')).toBe('42501');
    expect(await asApp('CREATE TABLE sneaky (id int)')).toBe('42501');
    expect(await asApp('SELECT * FROM schema_migrations')).toBe('42501');
  });

  it('cannot create or delete tenants (tenant lifecycle is a privileged path, session 7)', async () => {
    expect(await asApp(`INSERT INTO tenants (name) VALUES ('Neu')`)).toBe('42501');
    expect(await asApp('DELETE FROM tenants')).toBe('42501');
  });
});

describe('every table is protected', () => {
  it('has RLS enabled AND forced on every table', async () => {
    const r = await asRole<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      env.migratorUrl,
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname = ANY($1) ORDER BY relname`,
      [[...TABLES]],
    );
    expect(r.rows).toEqual(
      [...TABLES]
        .sort()
        .map((relname) => ({ relname, relrowsecurity: true, relforcerowsecurity: true })),
    );
  });

  it('every table except tenants has a non-null tenant_id column', async () => {
    const r = await asRole<{ table_name: string; is_nullable: string }>(
      env.migratorUrl,
      `SELECT table_name, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name = 'tenant_id' ORDER BY table_name`,
    );
    expect(r.rows).toEqual([
      { table_name: 'ai_budget_month', is_nullable: 'NO' },
      { table_name: 'ai_calls', is_nullable: 'NO' },
      { table_name: 'ai_reservations', is_nullable: 'NO' },
      { table_name: 'audit_heads', is_nullable: 'NO' },
      { table_name: 'audit_log', is_nullable: 'NO' },
      { table_name: 'billing_customers', is_nullable: 'NO' },
      { table_name: 'customers', is_nullable: 'NO' },
      { table_name: 'demo_sandboxes', is_nullable: 'NO' },
      { table_name: 'documents', is_nullable: 'NO' },
      { table_name: 'export_incoming', is_nullable: 'NO' },
      { table_name: 'export_invoices', is_nullable: 'NO' },
      { table_name: 'exports', is_nullable: 'NO' },
      { table_name: 'extractions', is_nullable: 'NO' },
      { table_name: 'incoming_files', is_nullable: 'NO' },
      { table_name: 'incoming_invoices', is_nullable: 'NO' },
      { table_name: 'incoming_validations', is_nullable: 'NO' },
      { table_name: 'invites', is_nullable: 'NO' },
      { table_name: 'invoice_artifacts', is_nullable: 'NO' },
      { table_name: 'invoice_counters', is_nullable: 'NO' },
      { table_name: 'invoice_validations', is_nullable: 'NO' },
      { table_name: 'invoices', is_nullable: 'NO' },
      { table_name: 'jobs', is_nullable: 'NO' },
      { table_name: 'master_data_audit', is_nullable: 'NO' },
      { table_name: 'memberships', is_nullable: 'NO' },
      { table_name: 'number_range_prefixes', is_nullable: 'NO' },
      { table_name: 'number_range_starts', is_nullable: 'NO' },
      { table_name: 'onboarding_marks', is_nullable: 'NO' },
      // The one deliberate exception: a session exists before a company is chosen (accounts-schema.test.ts).
      { table_name: 'sessions', is_nullable: 'YES' },
      { table_name: 'stripe_events', is_nullable: 'NO' },
      { table_name: 'subscriptions', is_nullable: 'NO' },
      { table_name: 'templates', is_nullable: 'NO' },
      { table_name: 'tenant_master_data', is_nullable: 'NO' },
    ]);
  });
});
