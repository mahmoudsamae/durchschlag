import { randomBytes, randomUUID } from 'node:crypto';

import pg from 'pg';
import { inject } from 'vitest';

// Helpers for the worker tests. The database is the throwaway one that packages/db's global setup creates; this file
// only describes what it provides.

declare module 'vitest' {
  export interface ProvidedContext {
    db: {
      database: string;
      adminUrl: string;
      migratorUrl: string;
      appUrl: string;
      workerUrl: string;
    };
  }
}

export const env = inject('db');

/** One statement as the given role, outside any tenant context (the migrator for setup and inspection). */
export async function sql<T extends pg.QueryResultRow = pg.QueryResultRow>(
  url: string,
  text: string,
  values: unknown[] = [],
): Promise<pg.QueryResult<T>> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await client.query<T>(text, values);
  } finally {
    await client.end();
  }
}

export interface Seeded {
  readonly tenantId: string;
  readonly userId: string;
}

/** A tenant with one owner (fictitious data). */
export async function seedTenant(name = 'Bäckerei Muster GmbH'): Promise<Seeded> {
  const tenantId = randomUUID();
  const userId = randomUUID();
  await sql(env.migratorUrl, 'INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, name]);
  await sql(env.migratorUrl, 'INSERT INTO users (id, email) VALUES ($1, $2)', [
    userId,
    `${userId}@example.test`,
  ]);
  await sql(
    env.migratorUrl,
    `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [tenantId, userId],
  );
  return { tenantId, userId };
}

/** Makes a new demo sandbox (ADR-0006) through the function the web app uses. */
export async function seedSandbox(): Promise<Seeded> {
  const r = await sql<{ result: string }>(
    env.appUrl,
    `SELECT auth.start_demo($1, $2, $3, NULL, 'Bäckerei Muster GmbH', 3, 3600, 86400, 200) AS result`,
    [randomBytes(32), `d:${randomUUID()}`, randomBytes(32)],
  );
  if (r.rows[0]?.result !== 'started') throw new Error('no sandbox');
  const made = await sql<{ tenant_id: string; user_id: string }>(
    env.migratorUrl,
    'SELECT tenant_id, user_id FROM demo_sandboxes ORDER BY created_at DESC LIMIT 1',
  );
  const row = made.rows[0];
  if (!row) throw new Error('no sandbox');
  return { tenantId: row.tenant_id, userId: row.user_id };
}

/** The queue is global to the database: every test starts with an empty one. */
export const clearQueue = (): Promise<unknown> => sql(env.migratorUrl, 'DELETE FROM jobs');

export interface JobRow {
  id: string;
  status: string;
  attempts: number;
  locked_by: string | null;
  locked_until: Date | null;
  last_error: string | null;
  trace_id: string;
}

export async function jobRow(id: string): Promise<JobRow> {
  const r = await sql<JobRow>(env.migratorUrl, 'SELECT * FROM jobs WHERE id = $1', [id]);
  const row = r.rows[0];
  if (!row) throw new Error('job not found');
  return row;
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Polls until `check` returns a value, or fails after `timeoutMs`. */
export async function waitFor<T>(
  check: () => Promise<T | undefined | false>,
  timeoutMs: number,
  what: string,
  intervalMs = 20,
): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined && value !== false) return value;
    if (performance.now() > deadline)
      throw new Error(`timed out after ${String(timeoutMs)} ms waiting for: ${what}`);
    await sleep(intervalMs);
  }
}
