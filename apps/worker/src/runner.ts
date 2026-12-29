import type { ClaimedJob, JobLease, WorkerDb } from '@durchschlag/db';
import { readJob } from '@durchschlag/db';

import { errorCode, JobError, type HandlerRegistry } from './handlers.js';
import type { Logger } from './log.js';

export interface RunnerOptions {
  readonly db: WorkerDb;
  readonly handlers: HandlerRegistry;
  readonly log: Logger;
  readonly workerId: string;
  readonly concurrency: number;
  readonly pollMs: number;
  readonly leaseSeconds: number;
  readonly shutdownMs: number;
  readonly retryBaseSeconds: number;
}

export interface Runner {
  /** Starts the polling loop. */
  start(): void;
  /**
   * Graceful shutdown: stops claiming, lets running jobs finish for up to `shutdownMs`, then aborts and releases
   * the rest (back to `queued`, no failure counted). Resolves when the loop and all jobs are settled.
   */
  stop(): Promise<void>;
  /** Milliseconds since the queue last answered a claim or a lease renewal (for the heartbeat). */
  readonly sinceContact: () => number;
}

type JobState = 'running' | 'lost' | 'released';

/**
 * Milliseconds on a monotonic clock. Lease timers and durations use it, never the wall clock: an NTP step or a
 * changed system time must not abort a healthy handler early or keep a lost one running (ADR-0012, open question).
 * Expiry itself is decided by the database's now(); this clock only drives the local safety timer.
 */
const monotonicNow = (): number => performance.now();

interface RunningJob {
  readonly job: ClaimedJob;
  /** Taken before the claim was asked for, so a deadline computed from it is never later than the real one. */
  readonly claimedAt: number;
  readonly abort: AbortController;
  settled: Promise<void>;
  state: JobState;
}

/** Polls the queue, runs up to `concurrency` jobs, keeps their leases alive, and settles each one in the database. */
export function createRunner(options: RunnerOptions): Runner {
  const { db, handlers, log, workerId, concurrency, pollMs, leaseSeconds } = options;
  const running = new Map<string, RunningJob>();
  let stopping = false;
  let lastContact = monotonicNow();
  // A function, so that the compiler does not narrow the flag across the `await`s of the loop.
  const isStopping = (): boolean => stopping;
  /** Claimed jobs that wait for an older attempt of themselves to settle before they start. */
  let deferred = 0;
  let wake: (() => void) | undefined;
  let woken = false;
  let loop: Promise<void> | undefined;

  /** Wakes the loop: a job finished or a shutdown began. A wake-up that arrives mid-claim is remembered. */
  function notify(): void {
    woken = true;
    wake?.();
  }

  /** Sleeps up to `ms`, or until `notify` is called (or was called since the last pause). */
  const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      if (woken) {
        woken = false;
        resolve();
        return;
      }
      const timer = setTimeout(done, ms);
      function done(): void {
        clearTimeout(timer);
        wake = undefined;
        woken = false;
        resolve();
      }
      wake = done;
    });

  const lease = (job: ClaimedJob): JobLease => ({
    jobId: job.jobId,
    workerId,
    attempt: job.attempt,
  });

  async function runJob(entry: RunningJob): Promise<void> {
    const { job, abort } = entry;
    const started = monotonicNow();
    const fields = (extra: object = {}) => ({
      worker_id: workerId,
      job_id: job.jobId,
      type: job.type,
      attempt: job.attempt,
      ...extra,
    });

    // Lease renewal while the handler runs. A refusal means another worker owns the job now: stop the handler.
    let renewTimer: NodeJS.Timeout | undefined;
    const scheduleRenewal = (): void => {
      renewTimer = setTimeout(
        () => {
          void renew();
        },
        (leaseSeconds * 1000) / 3,
      );
    };
    async function renew(): Promise<void> {
      try {
        if (entry.state !== 'running') return;
        const askedAt = monotonicNow();
        const held = await db.renewLease(lease(job), leaseSeconds);
        lastContact = monotonicNow();
        if (!held) {
          entry.state = 'lost';
          log('warn', 'lease lost', fields({ code: 'lease_lost' }));
          abort.abort(new Error('lease_lost'));
          return;
        }
        armExpiry(askedAt);
      } catch {
        // The database did not answer. The lease still stands until it expires; try again at the next tick.
        log('warn', 'lease renewal failed', fields({ code: 'renew_error' }));
      }
      if (entry.state === 'running') scheduleRenewal();
    }
    // A worker that cannot prove it holds the lease must stop working: if no renewal succeeds before the lease
    // would have run out, abort the handler (another worker may already have the job).
    let expiryTimer: NodeJS.Timeout | undefined;
    function armExpiry(leaseStartedAt: number): void {
      if (expiryTimer) clearTimeout(expiryTimer);
      expiryTimer = setTimeout(
        () => {
          if (entry.state !== 'running') return;
          entry.state = 'lost';
          log('warn', 'lease expired locally', fields({ code: 'lease_expired' }));
          abort.abort(new Error('lease_expired'));
        },
        Math.max(0, leaseStartedAt + leaseSeconds * 1000 - monotonicNow()),
      );
    }
    armExpiry(entry.claimedAt);
    scheduleRenewal();

    let traceId: string | undefined;
    try {
      const handler = handlers[job.type];
      if (!handler) throw new JobError('no_handler', false);

      const data = await db.withJob({ ...lease(job), tenantId: job.tenantId }, (tx) => readJob(tx));
      traceId = data.traceId;
      log('info', 'job started', fields({ trace_id: traceId }));
      await handler({
        jobId: job.jobId,
        tenantId: job.tenantId,
        type: job.type,
        attempt: job.attempt,
        traceId,
        payload: data.payload,
        signal: abort.signal,
        withJob: (fn) => db.withJob({ ...lease(job), tenantId: job.tenantId }, fn),
      });
      if (entry.state !== 'running') return; // lost or released meanwhile: the database has moved on
      const done = await db.completeJob(lease(job));
      log(
        done ? 'info' : 'warn',
        done ? 'job done' : 'job result discarded',
        fields({
          ...(traceId ? { trace_id: traceId } : {}),
          duration_ms: Math.round(monotonicNow() - started),
          ...(done ? {} : { code: 'lease_lost' }),
        }),
      );
    } catch (error) {
      if (entry.state !== 'running') return; // the failure came from aborting a job we no longer own
      const code = errorCode(error);
      const retryable = !(error instanceof JobError) || error.retryable;
      try {
        const status = await db.failJob(lease(job), code, {
          retryable,
          baseSeconds: options.retryBaseSeconds,
        });
        log(
          'warn',
          'job failed',
          fields({
            ...(traceId ? { trace_id: traceId } : {}),
            duration_ms: Math.round(monotonicNow() - started),
            code,
            status: status ?? 'lease_lost',
          }),
        );
      } catch {
        // The failure could not be recorded. The lease expires and the job is claimed again.
        log('error', 'job failure not recorded', fields({ code: 'fail_job_error' }));
      }
    } finally {
      if (renewTimer) clearTimeout(renewTimer);
      if (expiryTimer) clearTimeout(expiryTimer);
    }
  }

  function startJob(job: ClaimedJob, claimedAt: number): void {
    const entry: RunningJob = {
      job,
      claimedAt,
      abort: new AbortController(),
      state: 'running',
      settled: Promise.resolve(),
    };
    running.set(job.jobId, entry); // counted before the handler starts
    entry.settled = runJob(entry)
      .catch(() => {
        log('error', 'job runner error', {
          worker_id: workerId,
          job_id: job.jobId,
          code: 'runner_error',
        });
      })
      .finally(() => {
        running.delete(job.jobId);
        notify();
      });
  }

  async function poll(): Promise<void> {
    while (!isStopping()) {
      const free = concurrency - running.size - deferred;
      if (free > 0) {
        try {
          const claimedAt = monotonicNow();
          const claimed = await db.claimJobs(workerId, free, leaseSeconds);
          lastContact = monotonicNow();
          if (isStopping()) {
            // Shutdown began while claiming: give these back at once.
            for (const job of claimed) await db.releaseJob(lease(job)).catch(() => false);
            break;
          }
          for (const job of claimed) {
            const previous = running.get(job.jobId);
            if (!previous) {
              startJob(job, claimedAt);
              continue;
            }
            // Our own earlier attempt of this job is still running (its lease ran out, for example because the
            // database was unreachable) and the job was claimed again, by us. Never two handlers for one job:
            // stop the old attempt and start the new one only when it has settled.
            previous.state = 'lost';
            previous.abort.abort(new Error('superseded'));
            log('warn', 'attempt superseded', {
              worker_id: workerId,
              job_id: job.jobId,
              type: job.type,
              attempt: job.attempt,
              code: 'superseded',
            });
            deferred++;
            void previous.settled.then(async () => {
              deferred--;
              if (isStopping()) await db.releaseJob(lease(job)).catch(() => false);
              else startJob(job, claimedAt);
            });
          }
          if (claimed.length > 0 && claimed.length === free) continue; // all slots busy: wait for a finish below
        } catch {
          log('error', 'claim failed', { worker_id: workerId, code: 'claim_error' });
        }
      }
      await pause(pollMs);
    }
  }

  return {
    sinceContact: () => monotonicNow() - lastContact,
    start() {
      if (loop) throw new Error('the runner is already started');
      log('info', 'worker started', { worker_id: workerId });
      loop = poll();
    },
    async stop() {
      if (stopping) return loop;
      stopping = true;
      log('info', 'worker stopping', { worker_id: workerId });
      notify();
      await loop;

      // Let running jobs finish, but not forever.
      let timer: NodeJS.Timeout | undefined;
      const grace = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => {
          resolve('timeout');
        }, options.shutdownMs);
      });
      const all = Promise.all([...running.values()].map((entry) => entry.settled)).then(
        () => 'finished' as const,
      );
      const outcome = await Promise.race([all, grace]);
      if (timer) clearTimeout(timer);
      if (outcome === 'timeout') {
        const rest = [...running.values()];
        for (const entry of rest) {
          if (entry.state !== 'running') continue;
          entry.state = 'released';
          entry.abort.abort(new Error('shutdown'));
          const released = await db.releaseJob(lease(entry.job)).catch(() => false);
          log('warn', 'job released', {
            worker_id: workerId,
            job_id: entry.job.jobId,
            type: entry.job.type,
            attempt: entry.job.attempt,
            code: 'shutdown',
            status: released ? 'queued' : 'lease_lost',
          });
        }
        await Promise.all(rest.map((entry) => entry.settled));
      }
      log('info', 'worker stopped', { worker_id: workerId });
    },
  };
}
