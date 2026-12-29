import type { Tx } from './db.js';

// Figures of the whole installation (ADR-0022): counts, codes and durations, never an id or a name. They work without
// a tenant (`withAnonymous`). Whoever shows them decides who may look: the health check and the operator page.

export interface QueueHealth {
  /** Jobs that wait, for a worker or for their retry. */
  readonly waiting: number;
  /** How long the oldest job that could run has been waiting. 0: none. */
  readonly oldestSeconds: number;
}

export async function queueHealth(tx: Tx): Promise<QueueHealth> {
  const r = await tx.query<{ waiting: number; oldest_seconds: number }>(
    'SELECT waiting, oldest_seconds FROM ops.queue_health()',
  );
  const row = r.rows[0];
  if (!row) throw new Error('queueHealth returned nothing');
  return { waiting: row.waiting, oldestSeconds: row.oldest_seconds };
}

export interface OpsMetrics {
  readonly counts: ReadonlyArray<{ type: string; status: string; jobs: number }>;
  readonly failures: ReadonlyArray<{
    type: string;
    status: 'failed' | 'dead';
    code: string;
    jobs: number;
    lastAt: Date;
  }>;
  /** Finished jobs of the last `hours` hours: the run time of the attempt that succeeded. */
  readonly durations: ReadonlyArray<{ type: string; jobs: number; p50Ms: number; p95Ms: number }>;
  readonly aiSpentMicros: number;
  readonly aiReservedMicros: number;
  readonly liveSandboxes: number;
}

export async function opsMetrics(tx: Tx, hours = 24): Promise<OpsMetrics> {
  const counts = await tx.query<{ type: string; status: string; jobs: number }>(
    'SELECT type, status, jobs FROM ops.job_counts()',
  );
  const failures = await tx.query<{
    type: string;
    status: 'failed' | 'dead';
    code: string;
    jobs: number;
    last_at: Date;
  }>('SELECT type, status, code, jobs, last_at FROM ops.job_failures()');
  const durations = await tx.query<{ type: string; jobs: number; p50_ms: number; p95_ms: number }>(
    'SELECT type, jobs, p50_ms, p95_ms FROM ops.job_durations($1)',
    [hours],
  );
  const totals = await tx.query<{
    ai_spent_micros: string;
    ai_reserved_micros: string;
    live_sandboxes: number;
  }>('SELECT * FROM ops.totals()');
  const total = totals.rows[0];
  return {
    counts: counts.rows,
    failures: failures.rows.map(({ last_at, ...row }) => ({ ...row, lastAt: last_at })),
    durations: durations.rows.map((d) => ({
      type: d.type,
      jobs: d.jobs,
      p50Ms: d.p50_ms,
      p95Ms: d.p95_ms,
    })),
    aiSpentMicros: Number(total?.ai_spent_micros ?? 0),
    aiReservedMicros: Number(total?.ai_reserved_micros ?? 0),
    liveSandboxes: total?.live_sandboxes ?? 0,
  };
}
