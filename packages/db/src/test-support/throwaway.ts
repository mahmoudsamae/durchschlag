import { randomBytes } from 'node:crypto';

import pg from 'pg';

import { dropDatabase } from '../bootstrap.js';

// Throwaway databases of the tests. Each name carries its creation time, because PostgreSQL does not record when
// a database was created: `durchschlag_test_<ms since epoch, base 36>_<12 hex>` (and `durchschlag_mig_...` for the
// migration tests). A run that dies before its teardown (an interrupted run, a WSL restart) leaves its database
// behind; the next run drops every throwaway database older than an hour before it creates its own.
//
// Only names in exactly this format are ever dropped. The development database `durchschlag`, `postgres`, and
// throwaway names of the old format (no time in the name, so their age is unknown) never match.

export const THROWAWAY_NAME = /^durchschlag_(test|mig)_([0-9a-z]{8,10})_([0-9a-f]{12})$/;

/** Older than this, a throwaway database belongs to a run that is gone (the longest suite takes minutes). */
export const STALE_AFTER_MS = 60 * 60 * 1000;

export function throwawayName(kind: 'test' | 'mig', now: number = Date.now()): string {
  return `durchschlag_${kind}_${now.toString(36)}_${randomBytes(6).toString('hex')}`;
}

/** The names among `names` that are throwaway databases created more than `maxAgeMs` before `now`. */
export function staleThrowaways(
  names: readonly string[],
  now: number = Date.now(),
  maxAgeMs: number = STALE_AFTER_MS,
): string[] {
  return names.filter((name) => {
    const match = THROWAWAY_NAME.exec(name);
    if (!match) return false;
    const created = parseInt(match[2] ?? '', 36);
    return Number.isSafeInteger(created) && now - created > maxAgeMs;
  });
}

/** Drops the stale throwaway databases of earlier runs. Returns what it dropped. */
export async function dropStaleThrowaways(
  adminUrl: string,
  now: number = Date.now(),
): Promise<string[]> {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  let names: string[];
  try {
    const r = await admin.query<{ datname: string }>(
      "SELECT datname FROM pg_database WHERE datname LIKE 'durchschlag\\_%' ESCAPE '\\'",
    );
    names = r.rows.map((row) => row.datname);
  } finally {
    await admin.end();
  }
  const stale = staleThrowaways(names, now);
  for (const name of stale) await dropDatabase(adminUrl, name);
  return stale;
}
