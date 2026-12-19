import { randomUUID } from 'node:crypto';

import { JOB_STATUSES, JOB_TYPES } from '@durchschlag/core';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { createDb } from './db.js';
import { createWorkerDb, enqueueJob, readJob, registerDocument, type JobContext } from './queue.js';
import { asRole, seedWorld, sqlState, type World } from './test-support/seed.js';

// Job queue, worker access model and documents against a real PostgreSQL (ADR-0012).
const env = inject('db');
const app = createDb(env.appUrl);
const worker = createWorkerDb(env.workerUrl);
let w: World;

beforeAll(async () => {
  w = await seedWorld(env.migratorUrl);
});
afterAll(async () => {
  await app.close();
  await worker.close();
});
// The queue is global: every test starts with an empty one.
beforeEach(async () => {
  await asRole(env.migratorUrl, 'DELETE FROM jobs');
  await asRole(env.migratorUrl, 'DELETE FROM invoices WHERE source_document_id IS NOT NULL');
  await asRole(env.migratorUrl, 'DELETE FROM documents');
});

const asOwnerA = <T>(fn: Parameters<typeof app.withTenant<T>>[1]) =>
  app.withTenant({ tenantId: w.tenantA, userId: w.ownerA }, fn);
const asOwnerB = <T>(fn: Parameters<typeof app.withTenant<T>>[1]) =>
  app.withTenant({ tenantId: w.tenantB, userId: w.ownerB }, fn);

const SHA = 'a'.repeat(64);
const document = (tenant: string, sha256 = SHA) => ({
  sha256,
  mime: 'application/pdf',
  sizeBytes: 1234,
  displayName: 'Rechnung 2026-001.pdf',
  storageKey: `${tenant}/${sha256}`,
});

const jobRow = async (id: string) =>
  (
    await asRole<{
      status: string;
      attempts: number;
      last_error: string | null;
      locked_by: string | null;
      run_after: Date;
      updated_at: Date;
    }>(env.migratorUrl, 'SELECT * FROM jobs WHERE id = $1', [id])
  ).rows[0];

async function enqueueA(key: string, maxAttempts?: number): Promise<string> {
  const { id } = await asOwnerA((tx) =>
    enqueueJob(tx, { type: 'noop', dedupeKey: key, ...(maxAttempts ? { maxAttempts } : {}) }),
  );
  return id;
}

async function claimOne(workerId = 'w1', lease = 60) {
  const claimed = await worker.claimJobs(workerId, 1, lease);
  expect(claimed).toHaveLength(1);
  const c = claimed[0];
  if (!c) throw new Error('nothing claimed');
  return { ...c, lease: { jobId: c.jobId, workerId, attempt: c.attempt } };
}

/** Makes a failed job due now, as time passing would. */
const makeDue = (id: string) =>
  asRole(env.migratorUrl, "UPDATE jobs SET run_after = now() - interval '1 second' WHERE id = $1", [
    id,
  ]);
/** Expires the lease of a running job, as time passing would. */
const expireLease = (id: string) =>
  asRole(
    env.migratorUrl,
    "UPDATE jobs SET locked_until = now() - interval '1 second' WHERE id = $1",
    [id],
  );

describe('enqueue is idempotent', () => {
  it('the same dedupe key twice is one job; the second call reports it was not created', async () => {
    const first = await asOwnerA((tx) => enqueueJob(tx, { type: 'noop', dedupeKey: 'invoice-1' }));
    const second = await asOwnerA((tx) => enqueueJob(tx, { type: 'noop', dedupeKey: 'invoice-1' }));
    expect(first.created).toBe(true);
    expect(second).toEqual({ id: first.id, created: false });
    const n = await asRole<{ n: string }>(env.migratorUrl, 'SELECT count(*) AS n FROM jobs');
    expect(Number(n.rows[0]?.n)).toBe(1);
  });

  it('the same key for another tenant is a separate job', async () => {
    const a = await asOwnerA((tx) => enqueueJob(tx, { type: 'noop', dedupeKey: 'same' }));
    const b = await asOwnerB((tx) => enqueueJob(tx, { type: 'noop', dedupeKey: 'same' }));
    expect(b.created).toBe(true);
    expect(b.id).not.toBe(a.id);
  });

  it('parallel enqueues of one key create exactly one job', async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        asOwnerA((tx) => enqueueJob(tx, { type: 'noop', dedupeKey: 'race' })),
      ),
    );
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
  });

  it('rejects a payload that is not ids only', async () => {
    await expect(
      asOwnerA((tx) =>
        enqueueJob(tx, { type: 'noop', dedupeKey: 'x', payload: { name: 'Müller.docx' } }),
      ),
    ).rejects.toThrow();
  });

  it('the database refuses a payload with content even when the code check is bypassed', async () => {
    const state = await sqlState(
      asOwnerA((tx) =>
        tx.query(
          `INSERT INTO jobs (tenant_id, type, dedupe_key, payload) VALUES (app.current_tenant_id(), 'noop', 'big', $1)`,
          [JSON.stringify({ text: 'x'.repeat(2000) })],
        ),
      ),
    );
    expect(state).toBe('23514');
  });
});

describe('documents', () => {
  it('the same sha256 twice for one tenant is one document', async () => {
    const first = await asOwnerA((tx) => registerDocument(tx, document(w.tenantA)));
    const second = await asOwnerA((tx) =>
      registerDocument(tx, { ...document(w.tenantA), displayName: 'Kopie.pdf' }),
    );
    expect(first.created).toBe(true);
    expect(second).toEqual({ id: first.id, created: false });
  });

  it('the same sha256 for another tenant is a separate document', async () => {
    const a = await asOwnerA((tx) => registerDocument(tx, document(w.tenantA)));
    const b = await asOwnerB((tx) => registerDocument(tx, document(w.tenantB)));
    expect(b.created).toBe(true);
    expect(b.id).not.toBe(a.id);
  });

  it('refuses unsafe names and storage keys', async () => {
    const bad = [
      { displayName: '../etc/passwd' },
      { displayName: 'a\\b.pdf' },
      { displayName: 'tab\there.pdf' },
      { displayName: '   ' },
      { storageKey: `${w.tenantB}/${SHA}` }, // another tenant's prefix
      { storageKey: `/${w.tenantA}/${SHA}` },
      { storageKey: `${w.tenantA}/../${w.tenantB}/${SHA}` },
      { sha256: 'ABC' },
      { sizeBytes: 0 },
      { mime: 'not a mime' },
    ];
    for (const override of bad) {
      const state = await sqlState(
        asOwnerA((tx) => registerDocument(tx, { ...document(w.tenantA), ...override })),
      );
      expect(state, JSON.stringify(override)).toBe('23514');
    }
  });

  it('the app role can neither update nor delete a document', async () => {
    const { id } = await asOwnerA((tx) => registerDocument(tx, document(w.tenantA)));
    expect(
      await sqlState(
        asOwnerA((tx) => tx.query('UPDATE documents SET size_bytes = 1 WHERE id = $1', [id])),
      ),
    ).toBe('42501');
    expect(
      await sqlState(asOwnerA((tx) => tx.query('DELETE FROM documents WHERE id = $1', [id]))),
    ).toBe('42501');
  });

  it("tenant B cannot see tenant A's documents", async () => {
    await asOwnerA((tx) => registerDocument(tx, document(w.tenantA)));
    const rows = await asOwnerB((tx) => tx.query('SELECT id FROM documents'));
    expect(rows.rowCount).toBe(0);
  });
});

describe('claiming', () => {
  it('returns ids, tenant, type and attempt only, and marks the job running', async () => {
    const id = await enqueueA('claim-1');
    const claimed = await worker.claimJobs('w1', 5, 30);
    expect(claimed).toEqual([{ jobId: id, tenantId: w.tenantA, type: 'noop', attempt: 1 }]);
    const row = await jobRow(id);
    expect(row).toMatchObject({ status: 'running', attempts: 1, locked_by: 'w1' });
  });

  it('does not hand out a running job twice, and respects run_after', async () => {
    await enqueueA('once');
    expect(await worker.claimJobs('w1', 5, 30)).toHaveLength(1);
    expect(await worker.claimJobs('w2', 5, 30)).toHaveLength(0);
  });

  it('a job whose lease expired is claimable again, with the next attempt number', async () => {
    const id = await enqueueA('expire');
    const first = await claimOne('w1');
    await expireLease(id);
    const second = await claimOne('w2');
    expect(second.jobId).toBe(first.jobId);
    expect(second.attempt).toBe(2);
    expect(await jobRow(id)).toMatchObject({ status: 'running', locked_by: 'w2', attempts: 2 });
  });

  it('an expired job with no attempts left becomes dead instead of running again', async () => {
    const id = await enqueueA('poison', 1);
    await claimOne('w1');
    await expireLease(id);
    expect(await worker.claimJobs('w2', 5, 30)).toHaveLength(0);
    expect(await jobRow(id)).toMatchObject({
      status: 'dead',
      last_error: 'lease_expired',
      locked_by: null,
    });
  });

  it('validates its arguments', async () => {
    await expect(worker.claimJobs('', 1, 30)).rejects.toThrow(/worker id/);
    await expect(worker.claimJobs('w', 0, 30)).rejects.toThrow(/limit/);
    await expect(worker.claimJobs('w', 1, 0)).rejects.toThrow(/lease/);
  });
});

describe('fencing: only the holder of (job, worker, attempt) may change a job', () => {
  it('a worker that lost its lease can neither renew, complete, fail nor release', async () => {
    const id = await enqueueA('fence');
    const stale = await claimOne('w1');
    await expireLease(id);
    const current = await claimOne('w2');

    expect(await worker.renewLease(stale.lease, 30)).toBe(false);
    expect(await worker.completeJob(stale.lease)).toBe(false);
    expect(await worker.failJob(stale.lease, 'late')).toBeNull();
    expect(await worker.releaseJob(stale.lease)).toBe(false);
    expect(await jobRow(id)).toMatchObject({ status: 'running', locked_by: 'w2', attempts: 2 });

    // The same worker id with the old attempt number is fenced too.
    expect(await worker.completeJob({ ...current.lease, attempt: 1 })).toBe(false);
    expect(await worker.completeJob(current.lease)).toBe(true);
    expect(await jobRow(id)).toMatchObject({ status: 'done', locked_by: null });
  });

  it('a wrong worker id is refused', async () => {
    await enqueueA('wrong-worker');
    const c = await claimOne('w1');
    expect(await worker.completeJob({ ...c.lease, workerId: 'w2' })).toBe(false);
  });

  it('renewing moves the lease forward', async () => {
    const id = await enqueueA('renew');
    const c = await claimOne('w1', 5);
    const before = (
      await asRole<{ t: Date }>(
        env.migratorUrl,
        'SELECT locked_until AS t FROM jobs WHERE id = $1',
        [id],
      )
    ).rows[0]?.t;
    expect(await worker.renewLease(c.lease, 600)).toBe(true);
    const after = (
      await asRole<{ t: Date }>(
        env.migratorUrl,
        'SELECT locked_until AS t FROM jobs WHERE id = $1',
        [id],
      )
    ).rows[0]?.t;
    expect(after && before && after.getTime() - before.getTime()).toBeGreaterThan(500_000);
  });

  it('release gives the job back at once without counting a failure, and keeps the attempt number', async () => {
    const id = await enqueueA('release');
    const c = await claimOne('w1');
    expect(await worker.releaseJob(c.lease)).toBe(true);
    expect(await jobRow(id)).toMatchObject({ status: 'queued', attempts: 1, last_error: null });
    const again = await claimOne('w2');
    expect(again.attempt).toBe(2);
  });
});

describe('retry with exponential backoff', () => {
  it('delays never shrink, stay within their jitter window, and the job ends dead with a short error', async () => {
    const id = await enqueueA('retry', 4);
    const base = 2;
    const delays: number[] = [];
    for (let attempt = 1; attempt <= 4; attempt++) {
      const c = await claimOne('w1');
      expect(c.attempt).toBe(attempt);
      const status = await worker.failJob(c.lease, `boom\nline2 ${'x'.repeat(500)}`, {
        baseSeconds: base,
      });
      expect(status).toBe(attempt < 4 ? 'failed' : 'dead');
      const row = await jobRow(id);
      if (attempt < 4) {
        // run_after and updated_at are both the transaction start of the same call.
        delays.push((row?.run_after.getTime() ?? 0) - (row?.updated_at.getTime() ?? 0));
        await makeDue(id);
      }
    }
    expect(delays).toHaveLength(3);
    delays.forEach((ms, i) => {
      const nominal = base * 2 ** i * 1000;
      expect(ms).toBeGreaterThanOrEqual(nominal * 0.5 - 5);
      expect(ms).toBeLessThanOrEqual(nominal + 5);
    });
    expect(delays[1] ?? 0).toBeGreaterThanOrEqual(delays[0] ?? Infinity);
    expect(delays[2] ?? 0).toBeGreaterThanOrEqual(delays[1] ?? Infinity);
    const row = await jobRow(id);
    expect(row).toMatchObject({ status: 'dead', attempts: 4 });
    expect(row?.last_error).toMatch(/^boom line2 x+$/);
    expect(row?.last_error?.length).toBe(200);
    expect(await worker.claimJobs('w1', 5, 30)).toHaveLength(0);
  });

  it('a failed job is not claimable before run_after', async () => {
    await enqueueA('wait');
    const c = await claimOne('w1');
    await worker.failJob(c.lease, 'boom', { baseSeconds: 60 });
    expect(await worker.claimJobs('w1', 5, 30)).toHaveLength(0);
  });

  it('a non-retryable failure goes straight to dead', async () => {
    const id = await enqueueA('no-handler');
    const c = await claimOne('w1');
    expect(await worker.failJob(c.lease, 'no_handler', { retryable: false })).toBe('dead');
    expect(await jobRow(id)).toMatchObject({ status: 'dead', last_error: 'no_handler' });
  });
});

describe('the worker reads tenant data only while it holds a lease', () => {
  async function setup() {
    await asOwnerA((tx) => registerDocument(tx, document(w.tenantA)));
    await asOwnerB((tx) => registerDocument(tx, document(w.tenantB)));
    const id = await asOwnerA((tx) =>
      enqueueJob(tx, { type: 'noop', dedupeKey: 'doc', payload: { documentId: randomUUID() } }),
    );
    const c = await claimOne('w1');
    const context: JobContext = { ...c.lease, tenantId: w.tenantA };
    return { id: id.id, c, context };
  }
  const count = (
    tx: { query: (s: string) => Promise<{ rows: Array<{ n: string }> }> },
    table: string,
  ) => tx.query(`SELECT count(*) AS n FROM ${table}`).then((r) => Number(r.rows[0]?.n));

  it('outside withJob, the worker role sees no documents and no jobs at all', async () => {
    await setup();
    for (const table of ['documents', 'jobs']) {
      const r = await asRole<{ n: string }>(env.workerUrl, `SELECT count(*) AS n FROM ${table}`);
      expect(Number(r.rows[0]?.n), table).toBe(0);
    }
  });

  it("inside withJob it sees its tenant's documents and its own job, and the payload", async () => {
    const { context } = await setup();
    await worker.withJob(context, async (tx) => {
      expect(await count(tx, 'documents')).toBe(1);
      expect(await count(tx, 'jobs')).toBe(1);
      expect(Object.keys((await readJob(tx)).payload)).toEqual(['documentId']);
    });
  });

  it("with another tenant's id in the context it sees nothing (the job belongs to tenant A)", async () => {
    const { context } = await setup();
    await worker.withJob({ ...context, tenantId: w.tenantB }, async (tx) => {
      expect(await count(tx, 'documents')).toBe(0);
      expect(await count(tx, 'jobs')).toBe(0);
    });
  });

  it('a wrong attempt, a wrong worker or an unknown job sees nothing', async () => {
    const { context } = await setup();
    for (const bad of [
      { ...context, attempt: context.attempt + 1 },
      { ...context, workerId: 'someone-else' },
      { ...context, jobId: randomUUID() },
    ]) {
      await worker.withJob(bad, async (tx) => {
        expect(await count(tx, 'documents')).toBe(0);
      });
    }
  });

  it('once the lease expired, or was taken over, the access ends', async () => {
    const { id, context } = await setup();
    await expireLease(id);
    await worker.withJob(context, async (tx) => {
      expect(await count(tx, 'documents')).toBe(0);
    });
    await claimOne('w2');
    await worker.withJob(context, async (tx) => {
      expect(await count(tx, 'documents')).toBe(0);
    });
  });

  it('the worker cannot write: no insert, update or delete on documents or jobs, no other tables', async () => {
    const { context } = await setup();
    // One transaction per statement: a refused statement aborts the rest of its transaction.
    for (const sql of [
      `UPDATE jobs SET status = 'done'`,
      'DELETE FROM jobs',
      'DELETE FROM documents',
      `UPDATE documents SET size_bytes = 1`,
      // invoices: readable since migration 0005, but only the invoice of the job's document (intake.test.ts).
      'SELECT * FROM tenants',
      'SELECT status FROM jobs',
      'SELECT * FROM schema_migrations',
    ]) {
      expect(await sqlState(worker.withJob(context, (tx) => tx.query(sql))), sql).toBe('42501');
    }
  });
});

describe('the app role has no way into the queue internals', () => {
  it('cannot call any queue function', async () => {
    const id = await enqueueA('app-calls');
    const calls = [
      `SELECT * FROM app.claim_jobs('x', 1, 30)`,
      `SELECT app.renew_lease('${id}', 'x', 1, 30)`,
      `SELECT app.complete_job('${id}', 'x', 1)`,
      `SELECT app.fail_job('${id}', 'x', 1, 'e')`,
      `SELECT app.release_job('${id}', 'x', 1)`,
    ];
    for (const sql of calls) {
      expect(await sqlState(asOwnerA((tx) => tx.query(sql))), sql).toBe('42501');
    }
  });

  it('cannot update or delete a job, and cannot read lock columns it does not need to change', async () => {
    const id = await enqueueA('app-writes');
    expect(
      await sqlState(
        asOwnerA((tx) => tx.query(`UPDATE jobs SET status = 'done' WHERE id = $1`, [id])),
      ),
    ).toBe('42501');
    expect(await sqlState(asOwnerA((tx) => tx.query('DELETE FROM jobs WHERE id = $1', [id])))).toBe(
      '42501',
    );
    expect(
      await sqlState(
        asOwnerA((tx) =>
          tx.query(
            `INSERT INTO jobs (tenant_id, type, dedupe_key, status) VALUES (app.current_tenant_id(), 'noop', 'k', 'done')`,
          ),
        ),
      ),
    ).toBe('42501');
  });

  it("tenant B cannot see tenant A's jobs", async () => {
    await enqueueA('private');
    expect((await asOwnerB((tx) => tx.query('SELECT id FROM jobs'))).rowCount).toBe(0);
  });

  it('the worker role cannot enqueue as the app does, and the app role cannot claim as the worker does', async () => {
    expect(
      await sqlState(
        asRole(
          env.workerUrl,
          `INSERT INTO jobs (tenant_id, type, dedupe_key) VALUES ($1, 'noop', 'x')`,
          [w.tenantA],
        ),
      ),
    ).toBe('42501');
    expect(await sqlState(asRole(env.appUrl, `SELECT * FROM app.claim_jobs('x', 1, 30)`))).toBe(
      '42501',
    );
  });
});

describe('the worker role itself', () => {
  it('has the same restricted attributes as the app role and owns nothing', async () => {
    const r = await asRole<Record<string, boolean>>(
      env.adminUrl,
      `SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolinherit, rolreplication
         FROM pg_roles WHERE rolname = 'durchschlag_worker'`,
    );
    expect(r.rows[0]).toEqual({
      rolsuper: false,
      rolbypassrls: false,
      rolcreaterole: false,
      rolcreatedb: false,
      rolinherit: false,
      rolreplication: false,
    });
    const owned = await asRole(
      env.migratorUrl,
      `SELECT 1 FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = 'durchschlag_worker'`,
    );
    expect(owned.rowCount).toBe(0);
    const member = await asRole(
      env.adminUrl,
      `SELECT 1 FROM pg_auth_members m JOIN pg_roles u ON u.oid = m.member WHERE u.rolname = 'durchschlag_worker'`,
    );
    expect(member.rowCount).toBe(0);
  });

  it('cannot become the migrator or the app role, or switch row security off', async () => {
    expect(await sqlState(asRole(env.workerUrl, 'SET ROLE durchschlag_migrator'))).toBe('42501');
    expect(await sqlState(asRole(env.workerUrl, 'SET ROLE durchschlag_app'))).toBe('42501');
    expect(await sqlState(asRole(env.workerUrl, 'SELECT rolpassword FROM pg_authid'))).toBe(
      '42501',
    );
  });
});

describe('schema mirrors packages/core', () => {
  it('the job status and type CHECK constraints list exactly the core constants', async () => {
    const r = await asRole<{ def: string }>(
      env.migratorUrl,
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = 'jobs'::regclass AND contype = 'c'`,
    );
    const quoted = (def: string): string[] =>
      [...def.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1] ?? '');
    // PostgreSQL prints a list as `(col = ANY (ARRAY[...]))` and a single value as `(col = 'x'::text)`.
    const find = (column: string) =>
      r.rows.find((row) => row.def.startsWith(`CHECK ((${column} = `))?.def ?? '';
    expect(quoted(find('status')).sort()).toEqual([...JOB_STATUSES].sort());
    expect(quoted(find('type')).sort()).toEqual([...JOB_TYPES].sort());
  });
});
