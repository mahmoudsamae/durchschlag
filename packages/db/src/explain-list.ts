import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

import { bootstrap, dropDatabase } from './bootstrap.js';
import { readAdminConfig, roleUrl } from './config.js';
import { loadRootEnv } from './env-file.js';
import { migrate } from './migrate.js';
import { APP_ROLE, MIGRATOR_ROLE } from './roles.js';
import { seedDemo, DEMO_TENANT_ID, DEMO_USER_ID } from './seed-demo.js';
import { seedList } from './seed-list.js';

// Measures the invoice list on a throwaway database. Never touches the development database `durchschlag`.

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

async function explain(client: pg.Client, sql: string, values: unknown[]): Promise<string> {
  const r = await client.query<{ 'QUERY PLAN': string }>(
    `EXPLAIN (ANALYZE, BUFFERS) ${sql}`,
    values,
  );
  return r.rows.map((row) => row['QUERY PLAN']).join('\n');
}

async function main(): Promise<void> {
  loadRootEnv();
  const config = readAdminConfig();
  const database = `durchschlag_test_${Date.now().toString(36)}_${randomBytes(6).toString('hex')}`;
  await bootstrap({ ...config, database });
  const migratorUrl = roleUrl(config.adminUrl, MIGRATOR_ROLE, config.migratorPassword, database);
  const appUrl = roleUrl(config.adminUrl, APP_ROLE, config.appPassword, database);
  try {
    await migrate({ connectionString: migratorUrl, directory: MIGRATIONS });
    await seedDemo(migratorUrl);
    const seeded = await seedList(migratorUrl);
    // Fresh inserts leave the planner with default estimates (a handful of rows). ANALYZE is what a
    // live table of this size would already have, and it is what lets LIMIT walk the ordered index.
    const migrator = new pg.Client({ connectionString: migratorUrl });
    await migrator.connect();
    try {
      await migrator.query('ANALYZE invoices');
    } finally {
      await migrator.end();
    }
    const app = new pg.Client({ connectionString: appUrl });
    await app.connect();
    try {
      await app.query('BEGIN');
      await app.query(`SELECT set_config('app.tenant_id', $1, true)`, [DEMO_TENANT_ID]);
      await app.query(`SELECT set_config('app.user_id', $1, true)`, [DEMO_USER_ID]);
      const page1 = await explain(
        app,
        `SELECT id, status, document_type, invoice_number, draft -> 'buyer' ->> 'name' AS buyer_name,
                sort_date, tax_inclusive, with_xrechnung
           FROM invoices
          WHERE TRUE
          ORDER BY sort_date DESC, id DESC
          LIMIT 51`,
        [],
      );
      const cursor = await app.query<{ sort_date: string; id: string }>(
        `SELECT sort_date::text, id FROM invoices ORDER BY sort_date DESC, id DESC OFFSET 5000 LIMIT 1`,
      );
      const row = cursor.rows[0];
      const deep = row
        ? await explain(
            app,
            `SELECT id, status, document_type, invoice_number, draft -> 'buyer' ->> 'name' AS buyer_name,
                    sort_date, tax_inclusive, with_xrechnung
               FROM invoices
              WHERE (sort_date, id) < ($1::date, $2::uuid)
              ORDER BY sort_date DESC, id DESC
              LIMIT 51`,
            [row.sort_date, row.id],
          )
        : 'no cursor';
      await app.query('ROLLBACK');
      console.log(`seeded ${String(seeded.inserted)} invoices in ${database}`);
      console.log('--- page 1 ---');
      console.log(page1);
      console.log('--- deep keyset ---');
      console.log(deep);
    } finally {
      await app.end();
    }
  } finally {
    await dropDatabase(config.adminUrl, database);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
