import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { createDb } from './db.js';
import { opsMetrics, queueHealth } from './ops.js';
import { createWorkerDb, enqueueJob, readJob } from './queue.js';
import { asRole, seedWorld, sqlState, type World } from './test-support/seed.js';

// Figures of the installation, job times and trace ids (migration 0022) against a real PostgreSQL.
const env = inject('db');
const db = createDb(env.appUrl);
const worker = createWorkerDb(env.workerUrl);
let w: World;
beforeAll(async () => {
  w = await seedWorld(env.migratorUrl);
});
beforeEach(async () => {
  await asRole(env.migratorUrl, 'DELETE FROM jobs');
});
afterAll(async () => {
  await Promise.all([db.close(), worker.close()]);
});

const enqueue = (dedupeKey: string, traceId?: string, own?: string) =>
  db.withTenant({ tenantId: w.tenantA, userId: w.ownerA, traceId }, (tx) =>
    enqueueJob(tx, { type: 'noop', dedupeKey, ...(own ? { traceId: own } : {}) }),
  );
const job = async (id: string) =>
  (
    await asRole<{ trace_id: string; started_at: Date | null; finished_at: Date | null }>(
      env.migratorUrl,
      'SELECT trace_id, started_at, finished_at FROM jobs WHERE id = $1',
      [id],
    )
  ).rows[0];
const health = () => db.withAnonymous(queueHealth);
const metrics = () => db.withAnonymous((tx) => opsMetrics(tx));
const claim = async () => {
  const [claimed] = await worker.claimJobs('w1', 1, 30);
  if (!claimed) throw new Error('nothing claimed');
  return {
    jobId: claimed.jobId,
    workerId: 'w1',
    attempt: claimed.attempt,
    tenantId: claimed.tenantId,
  };
};

describe('trace ids', () => {
  const trace = 'ab'.repeat(16);
  it('a job carries the id of the request that made it, and the worker reads it', async () => {
    const { id } = await enqueue('t1', trace);
    expect((await job(id))?.trace_id).toBe(trace);
    const lease = await claim();
    expect((await worker.withJob(lease, readJob)).traceId).toBe(trace);
  });

  it('an explicit id wins, no id or a wrong one gives a new one and never stops the insert', async () => {
    const own = 'cd'.repeat(16);
    expect((await job((await enqueue('t2', trace, own)).id))?.trace_id).toBe(own);
    for (const [i, bad] of [undefined, '', 'x', 'AB'.repeat(16), `${trace}'; --`].entries()) {
      const id = (await job((await enqueue(`t3-${String(i)}`, bad)).id))?.trace_id;
      expect(id).toMatch(/^[0-9a-f]{32}$/);
      expect(id).not.toBe(trace);
    }
  });

  it('does not stay on the connection: the next transaction has its own', async () => {
    const one = createDb(env.appUrl, { max: 1 });
    const make = (key: string, traceId?: string) =>
      one.withTenant({ tenantId: w.tenantA, userId: w.ownerA, traceId }, (tx) =>
        enqueueJob(tx, { type: 'noop', dedupeKey: key }),
      );
    await make('t4', trace);
    const { id } = await make('t5');
    expect((await job(id))?.trace_id).not.toBe(trace);
    await one.close();
  });
});

describe('job times', () => {
  it('measure the last attempt, and nothing after a job was given back', async () => {
    const { id } = await enqueue('a');
    expect(await job(id)).toMatchObject({ started_at: null, finished_at: null });
    const first = await claim();
    expect((await job(id))?.started_at).toBeInstanceOf(Date);
    await worker.releaseJob(first);
    expect(await job(id)).toMatchObject({ started_at: null, finished_at: null });
    const second = await claim();
    await worker.failJob(second, 'timeout', { baseSeconds: 0 });
    const failed = await job(id);
    expect(failed?.finished_at).toBeInstanceOf(Date);
    const third = await claim();
    const running = await job(id);
    expect(running?.finished_at).toBeNull();
    expect(running?.started_at?.getTime()).toBeGreaterThan(failed?.started_at?.getTime() ?? 0);
    await worker.completeJob(third);
    expect((await job(id))?.finished_at).toBeInstanceOf(Date);
  });
});

describe('queue health', () => {
  it('is calm when nothing waits and when a retry is only scheduled', async () => {
    expect(await health()).toEqual({ waiting: 0, oldestSeconds: 0 });
    await enqueue('later');
    await asRole(env.migratorUrl, `UPDATE jobs SET run_after = now() + interval '1 hour'`);
    expect(await health()).toEqual({ waiting: 1, oldestSeconds: 0 });
  });

  it('counts from the moment a job could run, and sees a job whose worker died', async () => {
    await enqueue('old');
    await asRole(env.migratorUrl, `UPDATE jobs SET run_after = now() - interval '400 seconds'`);
    expect((await health()).oldestSeconds).toBeGreaterThanOrEqual(400);
    await claim();
    expect(await health()).toEqual({ waiting: 0, oldestSeconds: 0 });
    await asRole(env.migratorUrl, `UPDATE jobs SET locked_until = now() - interval '600 seconds'`);
    expect((await health()).oldestSeconds).toBeGreaterThanOrEqual(600);
  });
});

describe('operator figures', () => {
  it('count jobs by state, failures by code and durations by type', async () => {
    for (let i = 1; i <= 20; i++) await enqueue(`d${String(i)}`);
    // 20 finished jobs of 100, 200 ... 2 000 ms, and one from before the migration without times.
    await asRole(
      env.migratorUrl,
      `UPDATE jobs SET status = 'done', started_at = now() - (substr(dedupe_key, 2)::int * interval '100 ms'),
                       finished_at = now()`,
    );
    await enqueue('before');
    await asRole(env.migratorUrl, `UPDATE jobs SET status = 'done' WHERE dedupe_key = 'before'`);
    await enqueue('bad');
    await worker.failJob(await claim(), 'pdf_unreadable', { retryable: false });
    const m = await metrics();
    expect(m.counts).toEqual([
      { type: 'noop', status: 'dead', jobs: 1 },
      { type: 'noop', status: 'done', jobs: 21 },
    ]);
    expect(m.failures).toMatchObject([
      { type: 'noop', status: 'dead', code: 'pdf_unreadable', jobs: 1 },
    ]);
    expect(m.durations).toEqual([{ type: 'noop', jobs: 20, p50Ms: 1050, p95Ms: 1905 }]);
  });

  it('show the AI cost of today and the sandboxes', async () => {
    await asRole(
      env.migratorUrl,
      `INSERT INTO ai_budget_day (day, spent_micros, reserved_micros)
       VALUES ((now() AT TIME ZONE 'UTC')::date, 1234, 5), ((now() AT TIME ZONE 'UTC')::date - 1, 999, 0)
       ON CONFLICT (day) DO UPDATE SET spent_micros = excluded.spent_micros, reserved_micros = excluded.reserved_micros`,
    );
    const live = await asRole<{ live: number }>(env.migratorUrl, 'SELECT live FROM demo_capacity');
    expect(await metrics()).toMatchObject({
      aiSpentMicros: 1234,
      aiReservedMicros: 5,
      liveSandboxes: live.rows[0]?.live,
    });
  });

  it('return no id: no column of the schema is a uuid or is called after a person or a company', async () => {
    const r = await asRole<{ fn: string; result: string }>(
      env.migratorUrl,
      `SELECT proname AS fn, pg_get_function_result(oid) AS result FROM pg_proc WHERE pronamespace = 'ops'::regnamespace`,
    );
    expect(r.rows).toHaveLength(5);
    for (const row of r.rows)
      expect(row.result, row.fn).not.toMatch(/uuid|tenant|user|name|email|payload/);
  });

  it('are closed to the worker role', async () => {
    expect(await sqlState(asRole(env.workerUrl, 'SELECT * FROM ops.totals()'))).toBe('42501');
  });
});
