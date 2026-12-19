import { copyFile, mkdtemp, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import pg from 'pg';
import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';

import { bootstrap, dropDatabase } from './bootstrap.js';
import { roleUrl } from './config.js';
import { migrate, MigrationError } from './migrate.js';
import { MIGRATOR_ROLE } from './roles.js';
import { MIGRATIONS_DIR } from './test-support/global-setup.js';
import { throwawayName } from './test-support/throwaway.js';

// Every test gets its own empty database and its own folder of migration files.
const db = inject('db');
let database = '';
let url = '';
let dir = '';

beforeEach(async () => {
  database = throwawayName('mig');
  await bootstrap({
    adminUrl: db.adminUrl,
    database,
    migratorPassword: db.migratorPassword,
    appPassword: db.appPassword,
    workerPassword: db.workerPassword,
  });
  url = roleUrl(db.adminUrl, MIGRATOR_ROLE, db.migratorPassword, database);
  dir = await mkdtemp(join(tmpdir(), 'durchschlag-migrations-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  await dropDatabase(db.adminUrl, database);
});

const file = (name: string, sql: string) => writeFile(join(dir, name), sql, 'utf8');

async function query<T extends pg.QueryResultRow>(sql: string): Promise<T[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<T>(sql)).rows;
  } finally {
    await client.end();
  }
}

const tableExists = async (name: string) =>
  (await query<{ t: string | null }>(`SELECT to_regclass('public.${name}')::text AS t`))[0]?.t !==
  null;

describe('migration runner', () => {
  it('applies pending files in order, records a checksum for each, and is idempotent', async () => {
    await file('0001_first.sql', 'CREATE TABLE first (id int);');
    await file('0002_second.sql', 'CREATE TABLE second (id int);');
    expect(await migrate({ connectionString: url, directory: dir })).toEqual({
      applied: ['0001_first.sql', '0002_second.sql'],
    });
    expect(await tableExists('first')).toBe(true);
    expect(await tableExists('second')).toBe(true);
    const rows = await query<{ filename: string; checksum: string }>(
      'SELECT filename, checksum FROM schema_migrations ORDER BY filename',
    );
    expect(rows.map((r) => r.filename)).toEqual(['0001_first.sql', '0002_second.sql']);
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.checksum))).toBe(true);
    // second run: nothing to do
    expect(await migrate({ connectionString: url, directory: dir })).toEqual({ applied: [] });
  });

  it('refuses an applied file that was changed, and applies nothing new', async () => {
    await file('0001_first.sql', 'CREATE TABLE first (id int);');
    await migrate({ connectionString: url, directory: dir });
    await file('0001_first.sql', 'CREATE TABLE first (id int, name text);');
    await file('0002_second.sql', 'CREATE TABLE second (id int);');
    const run = migrate({ connectionString: url, directory: dir });
    await expect(run).rejects.toBeInstanceOf(MigrationError);
    await expect(migrate({ connectionString: url, directory: dir })).rejects.toThrow(
      /0001_first\.sql was changed after it was applied/,
    );
    expect(await tableExists('second')).toBe(false);
  });

  it('does not treat a line-ending change (CRLF) as an edit', async () => {
    await file('0001_first.sql', 'CREATE TABLE first (id int);\nCREATE TABLE more (id int);\n');
    await migrate({ connectionString: url, directory: dir });
    await file('0001_first.sql', 'CREATE TABLE first (id int);\r\nCREATE TABLE more (id int);\r\n');
    expect(await migrate({ connectionString: url, directory: dir })).toEqual({ applied: [] });
  });

  it('refuses when an applied file is missing', async () => {
    await file('0001_first.sql', 'CREATE TABLE first (id int);');
    await migrate({ connectionString: url, directory: dir });
    await unlink(join(dir, '0001_first.sql'));
    await expect(migrate({ connectionString: url, directory: dir })).rejects.toThrow(
      /0001_first\.sql was applied but the file is missing/,
    );
  });

  it('refuses a new file that sorts before an applied one', async () => {
    await file('0002_second.sql', 'CREATE TABLE second (id int);');
    await migrate({ connectionString: url, directory: dir });
    await file('0001_late.sql', 'CREATE TABLE late (id int);');
    await expect(migrate({ connectionString: url, directory: dir })).rejects.toThrow(
      /0001_late\.sql sorts before the already applied 0002_second\.sql/,
    );
    expect(await tableExists('late')).toBe(false);
  });

  it('rolls back a failing file completely and records nothing for it', async () => {
    await file('0001_broken.sql', 'CREATE TABLE half (id int);\nSELECT * FROM does_not_exist;');
    await expect(migrate({ connectionString: url, directory: dir })).rejects.toThrow(
      /0001_broken\.sql failed/,
    );
    expect(await tableExists('half')).toBe(false);
    expect(await query('SELECT * FROM schema_migrations')).toEqual([]);
  });

  it('refuses files that do not follow the NNNN_name.sql pattern', async () => {
    await file('init.sql', 'CREATE TABLE x (id int);');
    await expect(migrate({ connectionString: url, directory: dir })).rejects.toThrow(
      /NNNN_name\.sql/,
    );
  });

  it('refuses two files with the same number', async () => {
    await file('0001_a.sql', 'SELECT 1;');
    await file('0001_b.sql', 'SELECT 1;');
    await expect(migrate({ connectionString: url, directory: dir })).rejects.toThrow(
      /number 0001 is used twice/,
    );
  });

  it('the real migrations apply to an empty database and a second run is a no-op', async () => {
    const first = await migrate({ connectionString: url, directory: MIGRATIONS_DIR });
    expect(first.applied.length).toBeGreaterThan(0);
    expect(await migrate({ connectionString: url, directory: MIGRATIONS_DIR })).toEqual({
      applied: [],
    });
  });

  it('0015 applies when invoices already exist (deferred number trigger, then ALTER TABLE)', async () => {
    const names = (await readdir(MIGRATIONS_DIR)).filter((n) => n.endsWith('.sql')).sort();
    for (const name of names.filter((n) => n < '0015')) {
      await copyFile(join(MIGRATIONS_DIR, name), join(dir, name));
    }
    await migrate({ connectionString: url, directory: dir });
    await query(`INSERT INTO tenants (name) VALUES ('Bestand GmbH')`);
    await query(
      `INSERT INTO invoices (tenant_id, document_type, draft)
         SELECT id, '380', '{"documentType":"380"}'::jsonb FROM tenants`,
    );
    for (const name of names.filter((n) => n >= '0015')) {
      await copyFile(join(MIGRATIONS_DIR, name), join(dir, name));
    }
    const rest = await migrate({ connectionString: url, directory: dir });
    expect(rest.applied).toContain('0015_lists_exports.sql');
    expect(
      await query<{ n: string }>(
        `SELECT count(*)::text AS n FROM invoices WHERE sort_date IS NULL`,
      ),
    ).toEqual([{ n: '0' }]);
  });
});
