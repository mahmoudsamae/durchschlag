import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DEMO_LIMITS } from '@durchschlag/core';
import { createDb, createWorkerDb, enqueueJob, registerDocument } from '@durchschlag/db';
import { artifactKey, createLocalStorage, originalKey } from '@durchschlag/storage';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { type DemoCleanupStep, runDemoCleanup } from './demo-cleanup.js';
import {
  clearQueue,
  env,
  seedSandbox,
  seedTenant,
  type Seeded,
  sql,
  waitFor,
} from './test-support.js';

// The cleanup of expired sandboxes, rows and files together (ADR-0006). That every table with a tenant_id is emptied and
// that the guards refuse everything else is tested in packages/db (demo.test.ts).

const app = createDb(env.appUrl);
const db = createWorkerDb(env.workerUrl, { max: 6 });
const root = mkdtempSync(join(tmpdir(), 'durchschlag-demo-clean-'));
const storage = createLocalStorage(root);

afterAll(async () => {
  await app.close();
  await db.close();
  rmSync(root, { recursive: true, force: true });
});

const clean = (workerId = 'w-clean') =>
  runDemoCleanup({ db, root, workerId, log: () => undefined });

/** A document with its row, audit entry, waiting job and file, and an artifact file next to it. */
async function fill(t: Seeded): Promise<Seeded> {
  const bytes = randomBytes(200);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const storageKey = originalKey(t.tenantId, sha256);
  await storage.write(storageKey, bytes);
  await storage.write(artifactKey(t.tenantId, sha256, 'pdf'), bytes);
  await app.withTenant(t, async (tx) => {
    await registerDocument(tx, {
      sha256,
      mime: 'application/pdf',
      sizeBytes: bytes.length,
      displayName: 'Rechnung.pdf',
      storageKey,
    });
    await enqueueJob(tx, { type: 'noop', dedupeKey: sha256 });
  });
  await sql(
    env.migratorUrl,
    `SELECT app.audit_append($1, 'invoice.finalized', 'invoice', gen_random_uuid(), '{"type":"380"}')`,
    [t.tenantId],
  );
  return t;
}
const expire = (t: Seeded) =>
  sql(
    env.migratorUrl,
    'UPDATE demo_sandboxes SET expires_at = now() - make_interval(secs => $2) WHERE tenant_id = $1',
    [t.tenantId, DEMO_LIMITS.purgeGraceSeconds + 1],
  );

/** Every row of the tenant in every table that has a tenant_id, and every file, as hashes. */
async function snapshot(t: Seeded): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const tables = await sql<{ name: string }>(
    env.migratorUrl,
    `SELECT c.table_name AS name FROM information_schema.columns c
       JOIN information_schema.tables t USING (table_schema, table_name)
      WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'`,
  );
  for (const { name } of tables.rows) {
    const r = await sql<{ n: number; hash: string }>(
      env.migratorUrl,
      `SELECT count(*)::int AS n, md5(string_agg(x::text, '|' ORDER BY x::text)) AS hash
         FROM "${name}" x WHERE tenant_id = $1`,
      [t.tenantId],
    );
    const row = r.rows[0];
    if (row && row.n > 0) out[name] = row.hash;
  }
  const dir = join(root, t.tenantId);
  if (existsSync(dir)) {
    for (const file of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const path = join(file.parentPath, file.name);
      out[path] = createHash('sha256').update(readFileSync(path)).digest('hex');
    }
  }
  return out;
}
const live = async () =>
  (
    await sql<{ live: number; rows: number }>(
      env.migratorUrl,
      'SELECT live, (SELECT count(*)::int FROM demo_sandboxes) AS rows FROM demo_capacity',
    )
  ).rows[0];

beforeEach(async () => {
  await clearQueue();
  await sql(
    env.migratorUrl,
    `UPDATE demo_sandboxes SET expires_at = LEAST(expires_at, now() - interval '1 hour')`,
  );
  await clean('w-before');
});

describe('cleanup of expired sandboxes', () => {
  it('deletes rows and files of the expired ones only, and a second round changes nothing', async () => {
    const gone = [await fill(await seedSandbox()), await fill(await seedSandbox())];
    const others = [await fill(await seedSandbox()), await fill(await seedTenant())];
    const before = await Promise.all(others.map(snapshot));
    for (const s of before) expect(Object.keys(s).length).toBeGreaterThanOrEqual(6);
    for (const g of gone) await expire(g);

    expect(await clean()).toEqual({ removed: 2, failed: 0 });
    for (const g of gone) {
      expect(await snapshot(g)).toEqual({});
      expect(existsSync(join(root, g.tenantId))).toBe(false);
    }
    expect(await Promise.all(others.map(snapshot))).toEqual(before);
    expect(await live()).toEqual({ live: 1, rows: 1 });

    expect(await clean()).toEqual({ removed: 0, failed: 0 });
    expect(await Promise.all(others.map(snapshot))).toEqual(before);
  });

  it('several workers at once: every sandbox is deleted once', async () => {
    const gone: Seeded[] = [];
    for (let i = 0; i < 6; i += 1) gone.push(await fill(await seedSandbox()));
    for (const g of gone) await expire(g);
    const results = await Promise.all(['a', 'b', 'c'].map((w) => clean(`w-${w}`)));
    expect(results.reduce((n, r) => n + r.removed, 0)).toBe(6);
    expect(results.reduce((n, r) => n + r.failed, 0)).toBe(0);
    expect(await live()).toEqual({ live: 0, rows: 0 });
  });

  it('leaves a sandbox alone during the grace period after its end', async () => {
    const t = await fill(await seedSandbox());
    await sql(
      env.migratorUrl,
      'UPDATE demo_sandboxes SET expires_at = now() WHERE tenant_id = $1',
      [t.tenantId],
    );
    expect(await clean()).toEqual({ removed: 0, failed: 0 });
    expect(existsSync(join(root, t.tenantId))).toBe(true);
  });
});

/** The real cleanup in a process of its own that dies right after `step`. */
async function killedAt(step: DemoCleanupStep): Promise<void> {
  const child = spawn(
    process.execPath,
    [join(import.meta.dirname, '..', 'dist', 'testing', 'demo-kill-child.js')],
    {
      env: {
        PATH: process.env['PATH'] ?? '',
        WORKER_DATABASE_URL: env.workerUrl,
        KILL_STORAGE_ROOT: root,
        KILL_AT: step,
      },
      stdio: 'ignore',
    },
  );
  const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('the child never reached the kill point'));
      }, 20_000);
      child.on('exit', (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    },
  );
  // POSIX reports SIGKILL, Windows an abrupt exit with a non-zero code.
  expect(exit.signal === 'SIGKILL' || (exit.code !== null && exit.code !== 0)).toBe(true);
}

describe('killed in the middle', () => {
  it.each([
    ['claimed', { row: true, files: true }],
    ['files', { row: true, files: false }],
    ['rows', { row: false, files: false }],
  ] as const)('after "%s": the next worker finishes, nobody else notices', async (step, left) => {
    const gone = await fill(await seedSandbox());
    const others = [await fill(await seedSandbox()), await fill(await seedTenant())];
    const before = await Promise.all(others.map(snapshot));
    await expire(gone);

    await killedAt(step);
    // What the dead process left behind proves where it died.
    expect('demo_sandboxes' in (await snapshot(gone))).toBe(left.row);
    expect(existsSync(join(root, gone.tenantId))).toBe(left.files);

    await waitFor(
      async () => {
        await clean();
        return (await live())?.rows === 1;
      },
      15_000,
      'the sandbox is deleted once the lease has run out',
      250,
    );
    expect(await snapshot(gone)).toEqual({});
    expect(existsSync(join(root, gone.tenantId))).toBe(false);
    expect(await Promise.all(others.map(snapshot))).toEqual(before);
    expect(await live()).toEqual({ live: 1, rows: 1 });
  });
});
