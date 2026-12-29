import { JobPayloadSchema, type JobPayload, type JobType } from '@durchschlag/core';
import pg from 'pg';

import { inTransaction, UUID, type Tx } from './db.js';

// Job queue and documents (ADR-0012). Two sides:
//  - app side, inside `withTenant`: `enqueueJob` and `registerDocument` (idempotent inserts);
//  - worker side, `createWorkerDb`: claim, renew, complete, fail and release through SECURITY DEFINER functions,
//    and `withJob` to touch tenant data while holding a lease.

export interface EnqueueInput {
  readonly type: JobType;
  /** Identifies the work, not the attempt: the same key enqueues the same job once. */
  readonly dedupeKey: string;
  /** Ids only (JobPayloadSchema). */
  readonly payload?: JobPayload;
  readonly maxAttempts?: number;
  /** 32 hex characters (W3C trace id). Absent: the one of the transaction (`withTenant`), or else a new one. */
  readonly traceId?: string;
}

export interface EnqueueResult {
  readonly id: string;
  /** False when the job already existed (same tenant, type and dedupe key). */
  readonly created: boolean;
}

/** Enqueues a job in the current tenant, inside the caller's transaction. Idempotent. */
export async function enqueueJob(tx: Tx, input: EnqueueInput): Promise<EnqueueResult> {
  const payload = JobPayloadSchema.parse(input.payload ?? {});
  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO jobs (tenant_id, type, dedupe_key, payload, max_attempts, trace_id)
     VALUES (app.current_tenant_id(), $1, $2, $3, COALESCE($4, 5), COALESCE($5, app.new_trace_id()))
     ON CONFLICT (tenant_id, type, dedupe_key) DO NOTHING
     RETURNING id`,
    [
      input.type,
      input.dedupeKey,
      JSON.stringify(payload),
      input.maxAttempts ?? null,
      input.traceId ?? null,
    ],
  );
  const row = inserted.rows[0];
  if (row) return { id: row.id, created: true };
  // Lost the race or enqueued before: ON CONFLICT waited for a concurrent insert to commit, so it is visible now.
  const existing = await tx.query<{ id: string }>(
    `SELECT id FROM jobs WHERE tenant_id = app.current_tenant_id() AND type = $1 AND dedupe_key = $2`,
    [input.type, input.dedupeKey],
  );
  const found = existing.rows[0];
  if (!found) throw new Error('enqueueJob: the job exists but is not visible to this tenant');
  return { id: found.id, created: false };
}

export interface DocumentInput {
  /** Lowercase hex sha256 of the file bytes. */
  readonly sha256: string;
  readonly mime: string;
  readonly sizeBytes: number;
  /** Shown to people only; never used as a path. */
  readonly displayName: string;
  /** Must start with `<tenant id>/` (checked by the database). */
  readonly storageKey: string;
  /** The upload check found JavaScript or an OpenAction in a PDF (flagged, not rejected; ADR-0013). Default false. */
  readonly activeContent?: boolean;
}

export interface RegisterDocumentResult {
  readonly id: string;
  /** False when this tenant already had a document with the same sha256: the upload is a duplicate. */
  readonly created: boolean;
}

/** Records a document of the current tenant. The same bytes twice are the same document. Idempotent. */
export async function registerDocument(
  tx: Tx,
  input: DocumentInput,
): Promise<RegisterDocumentResult> {
  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO documents (tenant_id, sha256, mime, size_bytes, display_name, storage_key, active_content)
     VALUES (app.current_tenant_id(), $1, $2, $3, $4, $5, $6)
     ON CONFLICT (tenant_id, sha256) DO NOTHING
     RETURNING id`,
    [
      input.sha256,
      input.mime,
      input.sizeBytes,
      input.displayName,
      input.storageKey,
      input.activeContent ?? false,
    ],
  );
  const row = inserted.rows[0];
  if (row) return { id: row.id, created: true };
  const existing = await tx.query<{ id: string }>(
    `SELECT id FROM documents WHERE tenant_id = app.current_tenant_id() AND sha256 = $1`,
    [input.sha256],
  );
  const found = existing.rows[0];
  if (!found) throw new Error('registerDocument: the document exists but is not visible');
  return { id: found.id, created: false };
}

// --- worker side ----------------------------------------------------------------------------------------------

/** What claiming returns: ids and the type, nothing else. */
export interface ClaimedJob {
  readonly jobId: string;
  readonly tenantId: string;
  readonly type: JobType;
  /** The attempt number of this claim; the fencing token for every later call. */
  readonly attempt: number;
}

/** The proof of a held lease: every call after claiming must present it. */
export interface JobLease {
  readonly jobId: string;
  readonly workerId: string;
  readonly attempt: number;
}

export interface JobContext extends JobLease {
  readonly tenantId: string;
}

export interface FailOptions {
  /** False: no retry, straight to `dead` (for example no handler for this type). Default true. */
  readonly retryable?: boolean;
  /** Base of the exponential backoff in seconds. Default 5. */
  readonly baseSeconds?: number;
}

export interface WorkerDb {
  claimJobs(workerId: string, limit: number, leaseSeconds: number): Promise<ClaimedJob[]>;
  /** False when the caller no longer holds the job. */
  renewLease(lease: JobLease, leaseSeconds: number): Promise<boolean>;
  /** False when the caller no longer holds the job. */
  completeJob(lease: JobLease): Promise<boolean>;
  /** The new status (`failed` = retry scheduled, `dead`), or null when the caller no longer holds the job. */
  failJob(lease: JobLease, error: string, options?: FailOptions): Promise<'failed' | 'dead' | null>;
  /** Gives the job back without counting a failure. False when the caller no longer holds it. */
  releaseJob(lease: JobLease): Promise<boolean>;
  /**
   * One transaction in which this worker may read the job's payload and the documents of the job's tenant, and
   * only while the lease is held (row level security asks the database). Anything else sees zero rows.
   */
  withJob<T>(context: JobContext, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Housekeeping without a tenant job: true when any tenant still points at this storage key. */
  storageKeyReferenced(key: string): Promise<boolean>;
  /**
   * Claims one demo sandbox that expired at least `graceSeconds` ago, ends its sessions and drops its jobs. Null:
   * nothing to do. After a crash the lease runs out and the sandbox is claimed again.
   */
  claimExpiredDemo(
    workerId: string,
    leaseSeconds: number,
    graceSeconds: number,
  ): Promise<string | null>;
  /** Deletes the sandbox this worker has claimed. The database refuses every other tenant (55000). */
  purgeDemoSandbox(tenantId: string, workerId: string): Promise<void>;
  close(): Promise<void>;
}

function checkLease(lease: JobLease): void {
  if (!UUID.test(lease.jobId) || lease.workerId.length < 1 || lease.workerId.length > 100) {
    throw new TypeError(
      'a job lease needs a job id that is a UUID and a worker id of 1 to 100 characters',
    );
  }
  if (!Number.isInteger(lease.attempt) || lease.attempt < 1) {
    throw new TypeError('a job lease needs an attempt number of 1 or more');
  }
}

/** A handle for the worker role (durchschlag_worker). It exposes the queue functions and `withJob`, no pool. */
export function createWorkerDb(connectionString: string, options: { max?: number } = {}): WorkerDb {
  const pool = new pg.Pool({ connectionString, max: options.max ?? 10 });

  return {
    async claimJobs(workerId, limit, leaseSeconds) {
      const r = await pool.query<{
        job_id: string;
        tenant_id: string;
        type: JobType;
        attempt: number;
      }>('SELECT job_id, tenant_id, type, attempt FROM app.claim_jobs($1, $2, $3)', [
        workerId,
        limit,
        leaseSeconds,
      ]);
      return r.rows.map((row) => ({
        jobId: row.job_id,
        tenantId: row.tenant_id,
        type: row.type,
        attempt: row.attempt,
      }));
    },
    async renewLease(lease, leaseSeconds) {
      checkLease(lease);
      const r = await pool.query<{ ok: boolean }>('SELECT app.renew_lease($1, $2, $3, $4) AS ok', [
        lease.jobId,
        lease.workerId,
        lease.attempt,
        leaseSeconds,
      ]);
      return r.rows[0]?.ok === true;
    },
    async completeJob(lease) {
      checkLease(lease);
      const r = await pool.query<{ ok: boolean }>('SELECT app.complete_job($1, $2, $3) AS ok', [
        lease.jobId,
        lease.workerId,
        lease.attempt,
      ]);
      return r.rows[0]?.ok === true;
    },
    async failJob(lease, error, failOptions = {}) {
      checkLease(lease);
      const r = await pool.query<{ status: 'failed' | 'dead' | null }>(
        'SELECT app.fail_job($1, $2, $3, $4, $5, $6) AS status',
        [
          lease.jobId,
          lease.workerId,
          lease.attempt,
          error,
          failOptions.retryable ?? true,
          failOptions.baseSeconds ?? 5,
        ],
      );
      return r.rows[0]?.status ?? null;
    },
    async releaseJob(lease) {
      checkLease(lease);
      const r = await pool.query<{ ok: boolean }>('SELECT app.release_job($1, $2, $3) AS ok', [
        lease.jobId,
        lease.workerId,
        lease.attempt,
      ]);
      return r.rows[0]?.ok === true;
    },
    withJob(context, fn) {
      checkLease(context);
      if (!UUID.test(context.tenantId)) {
        return Promise.reject(new TypeError('withJob needs a tenantId that is a UUID'));
      }
      return inTransaction(
        pool,
        [
          ['app.tenant_id', context.tenantId],
          ['app.job_id', context.jobId],
          ['app.worker_id', context.workerId],
          ['app.attempt', String(context.attempt)],
        ],
        fn,
      );
    },
    async storageKeyReferenced(key) {
      const r = await pool.query<{ ok: boolean }>('SELECT app.storage_key_referenced($1) AS ok', [
        key,
      ]);
      return r.rows[0]?.ok === true;
    },
    async claimExpiredDemo(workerId, leaseSeconds, graceSeconds) {
      const r = await pool.query<{ id: string | null }>(
        'SELECT app.claim_expired_demo($1, $2, $3) AS id',
        [workerId, leaseSeconds, graceSeconds],
      );
      return r.rows[0]?.id ?? null;
    },
    async purgeDemoSandbox(tenantId, workerId) {
      await pool.query('SELECT app.purge_demo_sandbox($1, $2)', [tenantId, workerId]);
    },
    close: () => pool.end(),
  };
}

export interface JobData {
  readonly payload: JobPayload;
  readonly traceId: string;
}

/** Reads payload and trace id of the job whose lease the transaction holds (inside `withJob`). */
export async function readJob(tx: Tx): Promise<JobData> {
  const r = await tx.query<{ payload: unknown; trace_id: string }>(
    'SELECT payload, trace_id FROM jobs WHERE id = app.current_job_id()',
  );
  const row = r.rows[0];
  if (!row) throw new Error('no job lease is held in this transaction');
  return { payload: JobPayloadSchema.parse(row.payload), traceId: row.trace_id };
}
