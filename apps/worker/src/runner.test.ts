import { randomUUID } from 'node:crypto';

import { createDb, createWorkerDb, enqueueJob, registerDocument } from '@durchschlag/db';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { JobError, type HandlerRegistry } from './handlers.js';
import type { LogFields, Logger } from './log.js';
import { createRunner, type Runner, type RunnerOptions } from './runner.js';
import {
  clearQueue,
  env,
  jobRow,
  seedTenant,
  sleep,
  sql,
  waitFor,
  type Seeded,
} from './test-support.js';

const app = createDb(env.appUrl);
const dbs: Array<{ close: () => Promise<void> }> = [app];
let tenant: Seeded;

beforeAll(async () => {
  tenant = await seedTenant();
});
afterAll(async () => {
  await Promise.all(dbs.map((db) => db.close()));
});
beforeEach(clearQueue);

const inTenant = <T>(fn: Parameters<typeof app.withTenant<T>>[1]) =>
  app.withTenant({ tenantId: tenant.tenantId, userId: tenant.userId }, fn);

const enqueue = async (key: string, maxAttempts?: number) =>
  (
    await inTenant((tx) =>
      enqueueJob(tx, { type: 'noop', dedupeKey: key, ...(maxAttempts ? { maxAttempts } : {}) }),
    )
  ).id;

const silent: Logger = () => undefined;

// A test that fails before it stops its runner must not leave it claiming the jobs of the next test.
const runners: Runner[] = [];
afterEach(async () => {
  await Promise.all(runners.splice(0).map((runner) => runner.stop()));
});

function runnerFor(
  workerId: string,
  handlers: HandlerRegistry,
  overrides: Partial<RunnerOptions> = {},
) {
  const db = createWorkerDb(env.workerUrl, { max: 8 });
  dbs.push(db);
  const runner = createRunner({
    db,
    handlers,
    log: silent,
    workerId,
    concurrency: 2,
    pollMs: 20,
    leaseSeconds: 30,
    shutdownMs: 2000,
    retryBaseSeconds: 0.2,
    ...overrides,
  });
  runners.push(runner);
  return runner;
}

describe('two workers, 200 jobs', () => {
  it('every job runs exactly once, at most `concurrency` at a time per worker', async () => {
    await inTenant(async (tx) => {
      for (let i = 0; i < 200; i++)
        await enqueueJob(tx, { type: 'noop', dedupeKey: `job-${String(i)}` });
    });

    const runs = new Map<string, string[]>(); // job id -> workers that ran it
    const active = { 'w-a': 0, 'w-b': 0 };
    const peak = { 'w-a': 0, 'w-b': 0 };
    const handlerFor = (worker: 'w-a' | 'w-b'): HandlerRegistry => ({
      noop: async ({ jobId }) => {
        runs.set(jobId, [...(runs.get(jobId) ?? []), worker]);
        active[worker]++;
        peak[worker] = Math.max(peak[worker], active[worker]);
        await sleep(5);
        active[worker]--;
      },
    });
    const a = runnerFor('w-a', handlerFor('w-a'));
    const b = runnerFor('w-b', handlerFor('w-b'));
    const started = Date.now();
    a.start();
    b.start();

    await waitFor(
      async () => {
        const r = await sql<{ n: string }>(
          env.migratorUrl,
          `SELECT count(*) AS n FROM jobs WHERE status = 'done'`,
        );
        return Number(r.rows[0]?.n) === 200 || undefined;
      },
      30_000,
      '200 jobs done',
      50,
    );
    const elapsed = Date.now() - started;
    await Promise.all([a.stop(), b.stop()]);

    expect(runs.size).toBe(200);
    expect([...runs.values()].filter((workers) => workers.length !== 1)).toEqual([]);
    const rows = await sql<{ status: string; attempts: number; n: string }>(
      env.migratorUrl,
      `SELECT status, attempts, count(*) AS n FROM jobs GROUP BY status, attempts`,
    );
    expect(rows.rows).toEqual([{ status: 'done', attempts: 1, n: '200' }]);
    expect(peak['w-a']).toBeLessThanOrEqual(2);
    expect(peak['w-b']).toBeLessThanOrEqual(2);
    const byWorker = (w: string) => [...runs.values()].filter((workers) => workers[0] === w).length;
    expect(byWorker('w-a')).toBeGreaterThan(0);
    expect(byWorker('w-b')).toBeGreaterThan(0);
    console.log(
      `[200 jobs] ${String(elapsed)} ms, w-a ran ${String(byWorker('w-a'))}, w-b ran ${String(byWorker('w-b'))}, peak concurrency ${String(peak['w-a'])}/${String(peak['w-b'])}`,
    );
  });
});

describe('retry', () => {
  it('a failing handler is retried with growing delays and ends dead with a short code, not the message', async () => {
    const id = await enqueue('always-fails', 4);
    const starts: number[] = [];
    const runner = runnerFor('w-r', {
      noop: () => {
        starts.push(Date.now());
        return Promise.reject(new Error('secret invoice content of Müller GmbH'));
      },
    });
    runner.start();
    await waitFor(
      async () => (await jobRow(id)).status === 'dead' || undefined,
      20_000,
      'job dead',
      50,
    );
    await runner.stop();

    expect(starts).toHaveLength(4);
    const gaps = starts.slice(1).map((t, i) => t - (starts[i] ?? 0));
    const base = 0.2;
    gaps.forEach((gap, i) => {
      expect(gap, `gap ${String(i + 1)}`).toBeGreaterThanOrEqual(base * 2 ** i * 1000 * 0.5 - 30);
    });
    expect(gaps[2] ?? 0).toBeGreaterThan(gaps[0] ?? Infinity);
    const row = await jobRow(id);
    expect(row).toMatchObject({ status: 'dead', attempts: 4, last_error: 'Error' });
    console.log(
      `[retry] attempt gaps in ms: ${gaps.join(', ')} (base ${String(base * 1000)} ms, equal jitter)`,
    );
  });

  it('stores the code of a JobError', async () => {
    const id = await enqueue('coded', 1);
    const runner = runnerFor('w-c', {
      noop: () => Promise.reject(new JobError('unreadable_file')),
    });
    runner.start();
    await waitFor(
      async () => (await jobRow(id)).status === 'dead' || undefined,
      10_000,
      'job dead',
    );
    await runner.stop();
    expect((await jobRow(id)).last_error).toBe('unreadable_file');
  });

  it('a type without a handler goes straight to dead', async () => {
    const id = await enqueue('no-handler');
    const runner = runnerFor('w-n', {});
    runner.start();
    await waitFor(
      async () => (await jobRow(id)).status === 'dead' || undefined,
      10_000,
      'job dead',
    );
    await runner.stop();
    expect(await jobRow(id)).toMatchObject({ attempts: 1, last_error: 'no_handler' });
  });
});

describe('leases', () => {
  it('a wall clock jump of one hour does not abort a healthy job (monotonic lease timer)', async () => {
    const id = await enqueue('clock-jump');
    let aborted = false;
    const realNow = Date.now.bind(Date);
    // The system time steps forward by an hour while the claim is in flight (NTP step, manual change). A timer
    // that mixes a reading from before the step with one from after it would see the lease as long expired.
    const db = createWorkerDb(env.workerUrl, { max: 8 });
    dbs.push(db);
    let clock: { mockRestore(): void } | undefined;
    const jumpingDb = {
      ...db,
      claimJobs: async (...args: Parameters<typeof db.claimJobs>) => {
        const claimed = await db.claimJobs(...args);
        if (claimed.length > 0 && !clock) {
          clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 3_600_000);
        }
        return claimed;
      },
    };
    const runner = runnerFor(
      'w-clock',
      {
        noop: async ({ signal }) => {
          signal.addEventListener('abort', () => {
            aborted = true;
          });
          await sleep(1500);
        },
      },
      { leaseSeconds: 3, db: jumpingDb },
    );
    try {
      runner.start();
      await waitFor(async () => (await jobRow(id)).status === 'done' || undefined, 10_000, 'done');
      await runner.stop();
    } finally {
      clock?.mockRestore();
    }
    expect(clock).toBeDefined();
    expect(aborted).toBe(false);
    expect(await jobRow(id)).toMatchObject({ attempts: 1, status: 'done' });
  });

  it('renewal keeps a long job away from other workers', async () => {
    const id = await enqueue('long');
    const runner = runnerFor('w-l', { noop: () => sleep(2500) }, { leaseSeconds: 1 });
    runner.start();
    await waitFor(
      async () => (await jobRow(id)).status === 'running' || undefined,
      10_000,
      'running',
    );
    const thief = createWorkerDb(env.workerUrl);
    dbs.push(thief);
    let stolen = 0;
    const until = Date.now() + 2300;
    while (Date.now() < until) {
      stolen += (await thief.claimJobs('thief', 5, 30)).length;
      await sleep(150);
    }
    expect(stolen).toBe(0);
    await waitFor(async () => (await jobRow(id)).status === 'done' || undefined, 10_000, 'done');
    await runner.stop();
    expect(await jobRow(id)).toMatchObject({ attempts: 1 });
  });

  it('a worker that loses its lease stops the handler and does not complete the job', async () => {
    const id = await enqueue('stolen');
    let aborted = false;
    const runner = runnerFor(
      'w-s',
      {
        noop: async ({ signal }) => {
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => {
              aborted = true;
              resolve();
            });
          });
        },
      },
      // One slot, so that this worker does not poll (and re-claim its own expired job) while it is busy.
      // It renews every second; the takeover below happens within milliseconds of the start.
      { concurrency: 1, leaseSeconds: 3 },
    );
    const thief = createWorkerDb(env.workerUrl);
    dbs.push(thief);
    // Opens the connection now, not in the middle of the takeover (renewing an unknown job claims nothing).
    await thief.renewLease({ jobId: randomUUID(), workerId: 'thief', attempt: 1 }, 30);
    runner.start();
    await waitFor(
      async () => (await jobRow(id)).status === 'running' || undefined,
      10_000,
      'running',
    );
    // Another worker takes over (as if this one had been paused for longer than the lease).
    await sql(
      env.migratorUrl,
      `UPDATE jobs SET locked_until = now() - interval '1 second' WHERE id = $1`,
      [id],
    );
    const [stolen] = await thief.claimJobs('thief', 1, 30);
    expect(stolen?.attempt).toBe(2);
    await waitFor(() => Promise.resolve(aborted || undefined), 5000, 'handler aborted');
    await runner.stop();
    expect(await jobRow(id)).toMatchObject({ status: 'running', locked_by: 'thief', attempts: 2 });
  });

  it('a worker that claims its own expired job never runs two handlers for it at once', async () => {
    const id = await enqueue('self-reclaim');
    const spans: Array<{ attempt: number; start: number; end: number }> = [];
    const runner = runnerFor('w-self', {
      noop: async ({ attempt, signal }) => {
        const span = { attempt, start: Date.now(), end: 0 };
        spans.push(span);
        // Attempt 1 hangs until it is told to stop; attempt 2 finishes at once.
        if (attempt === 1) {
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => {
              resolve();
            });
          });
          await sleep(100); // a handler that needs a moment to wind down
        }
        span.end = Date.now();
      },
    });
    runner.start();
    await waitFor(
      async () => (await jobRow(id)).status === 'running' || undefined,
      10_000,
      'running',
    );
    // The lease runs out while the first attempt is still running; the worker's own poll claims the job again.
    await sql(
      env.migratorUrl,
      `UPDATE jobs SET locked_until = now() - interval '1 second' WHERE id = $1`,
      [id],
    );
    await waitFor(async () => (await jobRow(id)).status === 'done' || undefined, 10_000, 'done');
    await runner.stop();
    expect(spans.map((s) => s.attempt)).toEqual([1, 2]);
    const [first, second] = spans;
    expect(second?.start ?? 0).toBeGreaterThanOrEqual(first?.end ?? Infinity); // no overlap
    expect(await jobRow(id)).toMatchObject({ status: 'done', attempts: 2 });
  });

  it('a worker that cannot renew stops its handler when the lease would have run out', async () => {
    const id = await enqueue('db-down');
    const real = createWorkerDb(env.workerUrl);
    dbs.push(real);
    // The database "does not answer" renewals (a network problem on the way, say).
    const flaky = { ...real, renewLease: () => Promise.reject(new Error('unreachable')) };
    let abortedAfter = 0;
    const runner = createRunner({
      db: flaky,
      handlers: {
        noop: async ({ signal }) => {
          const started = Date.now();
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => {
              // Only the first attempt counts: once its lease ran out the job is claimed again, and that
              // second attempt is aborted by the shutdown.
              if (abortedAfter === 0) abortedAfter = Date.now() - started;
              resolve();
            });
          });
        },
      },
      log: silent,
      workerId: 'w-flaky',
      concurrency: 1,
      pollMs: 20,
      leaseSeconds: 1,
      shutdownMs: 500,
      retryBaseSeconds: 1,
    });
    runners.push(runner);
    runner.start();
    await waitFor(() => Promise.resolve(abortedAfter || undefined), 5000, 'handler aborted');
    await runner.stop();
    expect(abortedAfter).toBeGreaterThanOrEqual(800);
    expect(abortedAfter).toBeLessThan(2000);
    // It did not report the job as done or failed: it no longer knows whether it still owns it.
    expect((await jobRow(id)).status).not.toBe('done');
  });
});

describe('graceful shutdown', () => {
  it('releases a job that does not finish within the grace period: queued again, no failure counted', async () => {
    const id = await enqueue('slow');
    let aborted = false;
    const runner = runnerFor(
      'w-g',
      {
        noop: async ({ signal }) => {
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => {
              aborted = true;
              resolve();
            });
          });
        },
      },
      { shutdownMs: 150 },
    );
    runner.start();
    await waitFor(
      async () => (await jobRow(id)).status === 'running' || undefined,
      10_000,
      'running',
    );
    await runner.stop();
    expect(aborted).toBe(true);
    expect(await jobRow(id)).toMatchObject({
      status: 'queued',
      attempts: 1,
      locked_by: null,
      last_error: null,
    });
  });

  it('lets a job finish when it is quick enough, and claims nothing new', async () => {
    const first = await enqueue('quick-1');
    const second = await enqueue('quick-2');
    const runner = runnerFor(
      'w-f',
      { noop: () => sleep(200) },
      { concurrency: 1, shutdownMs: 3000 },
    );
    runner.start();
    await waitFor(
      async () => (await jobRow(first)).status === 'running' || undefined,
      10_000,
      'running',
    );
    await runner.stop();
    expect((await jobRow(first)).status).toBe('done');
    expect(await jobRow(second)).toMatchObject({ status: 'queued', attempts: 0 });
  });
});

describe('contact to the queue (for the heartbeat)', () => {
  it('is renewed by every claim, and ages when the database is gone', async () => {
    let gone = false;
    const db = createWorkerDb(env.workerUrl, { max: 2 });
    dbs.push(db);
    const runner = runnerFor(
      'w-contact',
      {},
      {
        db: {
          ...db,
          claimJobs: (...args) =>
            gone ? Promise.reject(new Error('gone')) : db.claimJobs(...args),
        },
      },
    );
    runner.start();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(runner.sinceContact()).toBeLessThan(400);
    gone = true;
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(runner.sinceContact()).toBeGreaterThan(400);
  });
});

describe('logs', () => {
  it('are JSON lines with ids and codes only: no payload, no file name, no error message', async () => {
    const documentId = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
    await inTenant((tx) =>
      registerDocument(tx, {
        sha256: 'b'.repeat(64),
        mime: 'application/pdf',
        sizeBytes: 10,
        displayName: 'Geheime Rechnung Müller.pdf',
        storageKey: `${tenant.tenantId}/${'b'.repeat(64)}`,
      }),
    );
    const okId = (
      await inTenant((tx) =>
        enqueueJob(tx, { type: 'noop', dedupeKey: 'log-ok', payload: { documentId } }),
      )
    ).id;
    const badId = await enqueue('log-bad', 1);
    const lines: string[] = [];
    const log: Logger = (level, msg, fields) => {
      lines.push(JSON.stringify({ level, msg, ...fields }));
    };
    let calls = 0;
    const runner = runnerFor(
      'w-log',
      {
        noop: ({ payload }) => {
          calls++;
          if (Object.keys(payload).length === 0)
            return Promise.reject(new Error('Geheime Rechnung Müller.pdf'));
          return Promise.resolve();
        },
      },
      { log },
    );
    runner.start();
    await waitFor(
      async () =>
        ((await jobRow(okId)).status === 'done' && (await jobRow(badId)).status === 'dead') ||
        undefined,
      10_000,
      'both settled',
    );
    await runner.stop();
    expect(calls).toBe(2);

    const allowed = new Set<keyof LogFields | 'level' | 'msg'>([
      'level',
      'msg',
      'worker_id',
      'job_id',
      'trace_id',
      'type',
      'attempt',
      'duration_ms',
      'code',
      'status',
    ]);
    const text = lines.join('\n');
    expect(text).not.toContain('Geheime');
    expect(text).not.toContain('Müller');
    expect(text).not.toContain(documentId);
    expect(text).not.toContain(tenant.tenantId);
    for (const line of lines) {
      for (const key of Object.keys(JSON.parse(line) as object)) {
        expect(allowed.has(key as keyof LogFields), key).toBe(true);
      }
    }
    const done = lines
      .map((l) => JSON.parse(l) as LogFields & { msg: string })
      .find((l) => l.msg === 'job done');
    expect(done).toMatchObject({
      job_id: okId,
      trace_id: (await jobRow(okId)).trace_id,
      worker_id: 'w-log',
    });
  });
});
