import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import pg from 'pg';

// Minimal migration runner (ADR-0008): plain SQL files `NNNN_name.sql`, applied in order, each in its own
// transaction, recorded with a sha256 checksum. It refuses to continue when an applied file was changed or removed,
// or when a new file sorts before one that is already applied. An advisory lock serializes parallel runs.

export class MigrationError extends Error {
  override name = 'MigrationError';
}

export interface MigrateOptions {
  /** Connection as the migrator role (owner of the schema). */
  readonly connectionString: string;
  readonly directory: string;
}

const FILE_NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;
/** Arbitrary constant for pg_advisory_lock; only migrations use it. */
const LOCK_KEY = 804_2026;

/** Line endings are normalized, so a CRLF checkout of the same file does not count as an edit. */
const checksum = (sql: string): string =>
  createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');

interface MigrationFile {
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}

async function readMigrations(directory: string): Promise<MigrationFile[]> {
  const names = (await readdir(directory)).filter((n) => n.endsWith('.sql')).sort();
  const bad = names.filter((n) => !FILE_NAME.test(n));
  if (bad.length > 0) {
    throw new MigrationError(
      `not a migration file name (expected NNNN_name.sql): ${bad.join(', ')}`,
    );
  }
  const seen = new Map<string, string>();
  for (const name of names) {
    const number = name.slice(0, 4);
    const other = seen.get(number);
    if (other !== undefined)
      throw new MigrationError(`number ${number} is used twice: ${other}, ${name}`);
    seen.set(number, name);
  }
  return Promise.all(
    names.map(async (name) => {
      const sql = await readFile(join(directory, name), 'utf8');
      return { name, sql, checksum: checksum(sql) };
    }),
  );
}

/** Applies every pending migration. Returns the names that were applied in this run. */
export async function migrate(options: MigrateOptions): Promise<{ applied: string[] }> {
  const files = await readMigrations(options.directory);
  const client = new pg.Client({ connectionString: options.connectionString });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename   text PRIMARY KEY,
        checksum   text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const rows = await client.query<{ filename: string; checksum: string }>(
      'SELECT filename, checksum FROM schema_migrations ORDER BY filename',
    );
    const byName = new Map(files.map((f) => [f.name, f]));
    for (const row of rows.rows) {
      const file = byName.get(row.filename);
      if (file === undefined)
        throw new MigrationError(`${row.filename} was applied but the file is missing`);
      if (file.checksum !== row.checksum) {
        throw new MigrationError(
          `${row.filename} was changed after it was applied; add a new migration instead`,
        );
      }
    }

    const appliedNames = new Set(rows.rows.map((r) => r.filename));
    const lastApplied = rows.rows.at(-1)?.filename;
    const pending = files.filter((f) => !appliedNames.has(f.name));
    for (const file of pending) {
      if (lastApplied !== undefined && file.name < lastApplied) {
        throw new MigrationError(
          `${file.name} sorts before the already applied ${lastApplied}; renumber it`,
        );
      }
    }

    const applied: string[] = [];
    for (const file of pending) {
      await client.query('BEGIN');
      try {
        await client.query(file.sql);
        await client.query('INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)', [
          file.name,
          file.checksum,
        ]);
        await client.query('COMMIT');
        applied.push(file.name);
      } catch (error) {
        await client.query('ROLLBACK');
        throw new MigrationError(`${file.name} failed: ${(error as Error).message}`, {
          cause: error,
        });
      }
    }
    return { applied };
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => undefined);
    await client.end();
  }
}
