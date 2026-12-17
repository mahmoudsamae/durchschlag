import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createDb, createWorkerDb, enqueueJob } from '@durchschlag/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { HandlerRegistry } from './handlers.js';
import { createRunner } from './runner.js';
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

// Kill drill (docs/architecture.md, resilience): a worker dies while it holds a job; the lease runs out; another
// worker completes the job. Not lost, not run twice in parallel. Once in-process (deterministic), once with a real
// process that is killed with SIGKILL.

const app = createDb(env.appUrl);
let tenant: Seeded;
const open: ChildProcess[] = [];

beforeAll(async () => {
  tenant = await seedTenant();
});
afterAll(async () => {
  for (const child of open) child.kill('SIGKILL');
  await app.close();
});
beforeEach(clearQueue);

const enqueue = async (key: string): Promise<string> =>
  (
    await app.withTenant({ tenantId: tenant.tenantId, userId: tenant.userId }, (tx) =>
      enqueueJob(tx, { type: 'noop', dedupeKey: key }),
    )
  ).id;

describe('kill drill, in process', () => {
  it('a worker claims a job and goes silent: after the lease expires another worker completes it once', async () => {
    const id = await enqueue('drill');
    const dead = createWorkerDb(env.workerUrl);
    const survivorDb = createWorkerDb(env.workerUrl);
    try {
      // The "dead" worker: claims with a 1 second lease, then never renews, completes or fails.
      const [claimed] = await dead.claimJobs('dead-worker', 1, 1);
      if (!claimed) throw new Error('nothing claimed');
      const claimedAt = Date.now();
      const lockedUntil = (await jobRow(id)).locked_until?.getTime() ?? 0;

      const executions: Array<{ worker: string; at: number }> = [];
      const handlers: HandlerRegistry = {
        noop: async ({ jobId }) => {
          expect(jobId).toBe(id);
          executions.push({ worker: 'survivor', at: Date.now() });
          await sleep(50);
        },
      };
      const survivor = createRunner({
        db: survivorDb,
        handlers,
        log: () => undefined,
        workerId: 'survivor',
        concurrency: 2,
        pollMs: 50,
        leaseSeconds: 30,
        shutdownMs: 1000,
        retryBaseSeconds: 1,
      });
      survivor.start();
      await waitFor(
        async () => (await jobRow(id)).status === 'done' || undefined,
        15_000,
        'job done',
        20,
      );
      const doneAt = Date.now();
      await survivor.stop();

      expect(executions).toHaveLength(1); // run once
      const startedAt = executions[0]?.at ?? 0;
      expect(startedAt).toBeGreaterThanOrEqual(lockedUntil - 50); // not while the dead worker's lease stood
      expect(await jobRow(id)).toMatchObject({ status: 'done', attempts: 2, locked_by: null });
      // The dead worker wakes up late: it is fenced out.
      expect(
        await dead.completeJob({ jobId: id, workerId: 'dead-worker', attempt: claimed.attempt }),
      ).toBe(false);
      expect(
        await dead.renewLease({ jobId: id, workerId: 'dead-worker', attempt: claimed.attempt }, 30),
      ).toBe(false);
      expect(await jobRow(id)).toMatchObject({ status: 'done', attempts: 2 });
      console.log(
        `[kill drill, in process] claimed+died at +0 ms, lease expired at +${String(lockedUntil - claimedAt)} ms, survivor started at +${String(startedAt - claimedAt)} ms, done at +${String(doneAt - claimedAt)} ms`,
      );
    } finally {
      await dead.close();
      await survivorDb.close();
    }
  });
});

const MAIN = fileURLToPath(new URL('../dist/main.js', import.meta.url));

/** Starts the built worker as a child process. Its environment holds the worker settings only, no admin secrets. */
function spawnWorker(
  workerId: string,
  extra: Record<string, string>,
): { child: ChildProcess; lines: string[] } {
  if (!existsSync(MAIN))
    throw new Error('apps/worker/dist/main.js is missing: build the worker first (pnpm build)');
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('DB_')),
  );
  const child = spawn(process.execPath, [MAIN], {
    env: {
      ...base,
      WORKER_DATABASE_URL: env.workerUrl,
      WORKER_ID: workerId,
      WORKER_POLL_MS: '100',
      WORKER_LEASE_SECONDS: '2',
      ...extra,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  open.push(child);
  const lines: string[] = [];
  child.stdout.on('data', (chunk: Buffer) => {
    lines.push(...chunk.toString('utf8').split('\n').filter(Boolean));
  });
  return { child, lines };
}

const exited = (child: ChildProcess): Promise<void> =>
  new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    child.once('exit', () => {
      resolve();
    });
  });

describe('kill drill, real process', () => {
  it('SIGKILL of the worker process mid-job: the job completes on another worker after the lease expires', async () => {
    const id = await enqueue('real-drill');

    // Worker A takes the job and would work on it for a minute.
    const a = spawnWorker('proc-a', { WORKER_NOOP_DELAY_MS: '60000' });
    const running = await waitFor(
      async () => {
        const row = await jobRow(id);
        return row.status === 'running' && row.locked_by === 'proc-a' ? row : undefined;
      },
      30_000,
      'worker A holds the job',
    );
    const lockedUntilBeforeKill = running.locked_until?.getTime() ?? 0;
    const killedAt = Date.now();
    a.child.kill('SIGKILL');
    await exited(a.child);
    const exitedAt = Date.now();
    expect(a.child.signalCode === 'SIGKILL' || a.child.exitCode !== 0).toBe(true);
    // Nothing was completed or released by A: the row still says running, locked by A.
    expect(await jobRow(id)).toMatchObject({ status: 'running', locked_by: 'proc-a', attempts: 1 });

    // Worker B starts only after A is gone, so "not run twice in parallel" is a fact, not a race.
    const b = spawnWorker('proc-b', { WORKER_NOOP_DELAY_MS: '0' });
    const done = await waitFor(
      async () => {
        const row = await jobRow(id);
        return row.status === 'done' ? row : undefined;
      },
      30_000,
      'worker B completes the job',
    );
    const doneAt = Date.now();
    b.child.kill('SIGKILL');
    await exited(b.child);

    expect(done).toMatchObject({ status: 'done', attempts: 2, locked_by: null });
    // B ran it after A's lease had run out (renewals by A stopped at its death, so locked_until is at most one lease ahead of the kill).
    expect(doneAt).toBeGreaterThanOrEqual(lockedUntilBeforeKill - 100);
    const startedByB = b.lines.filter((l) => l.includes('"job started"'));
    expect(startedByB).toHaveLength(1);
    expect(a.lines.filter((l) => l.includes('"job done"'))).toHaveLength(0);
    // Process logs contain ids and codes only.
    for (const line of [...a.lines, ...b.lines]) {
      expect(line).not.toContain(tenant.tenantId);
      expect(() => {
        JSON.parse(line);
      }).not.toThrow();
    }
    const stillOne = await sql<{ n: string }>(
      env.migratorUrl,
      'SELECT count(*) AS n FROM jobs WHERE id = $1',
      [id],
    );
    expect(stillOne.rows[0]?.n).toBe('1');
    console.log(
      `[kill drill, real process] SIGKILL at +0 ms, process gone at +${String(exitedAt - killedAt)} ms, lease of A ran until +${String(lockedUntilBeforeKill - killedAt)} ms, job done by B at +${String(doneAt - killedAt)} ms`,
    );
  });
});
