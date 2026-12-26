import { z } from 'zod';

// Contract of the job queue (ADR-0012). The queue itself lives in PostgreSQL (packages/db); the database CHECK
// constraints mirror these lists exactly and a test compares both.

/**
 * Job types. `noop` only exists for tests. `convert` turns an uploaded DOCX/XLSX into a PDF (a PDF passes through),
 * checks its page count and creates the invoice (ADR-0013). `extract` follows `convert`: deterministic extraction
 * (cache, template, rules) and the move to review (ADR-0014). Payload of both: `{ documentId }`. `validate` builds and
 * validates the confirmed draft (KoSIT, Mustang) and moves `reviewed` to `validated` or `validation_failed`;
 * `render_artifacts` renders and archives the final XML and PDF of a finalized invoice (ADR-0017). Payload of both:
 * `{ invoiceId }`. `export` builds a GoBD ZIP or an accounting CSV for one tenant (ADR-0018). Payload: `{ exportId }`.
 * `receive` reads an incoming e-invoice out of an uploaded file (payload `{ documentId }`); `incoming_validate` asks
 * KoSIT about it (payload `{ incomingId }`, ADR-0021).
 */
export const JOB_TYPES = [
  'noop',
  'convert',
  'extract',
  'validate',
  'render_artifacts',
  'export',
  'billing_sync',
  'receive',
  'incoming_validate',
] as const;
export type JobType = (typeof JOB_TYPES)[number];

/**
 * `failed` means: the last attempt failed and a retry is scheduled (`run_after`). `dead` means: no attempts left
 * (or not retryable) and the job needs a human.
 */
export const JOB_STATUSES = ['queued', 'running', 'done', 'failed', 'dead'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** Largest payload the queue accepts, as JSON text (the database enforces the same limit). */
export const JOB_PAYLOAD_MAX_BYTES = 1024;

/** Payloads carry ids only: a few named UUIDs, never file content, file names or personal data. */
export const JobPayloadSchema = z
  .record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,39}$/), z.uuid())
  .refine((payload) => Object.keys(payload).length <= 10, 'at most 10 ids')
  // Keys and values are ASCII by the rules above, so characters equal bytes (core has no TextEncoder types).
  .refine(
    (payload) => JSON.stringify(payload).length <= JOB_PAYLOAD_MAX_BYTES,
    'payload too large',
  );
export type JobPayload = z.infer<typeof JobPayloadSchema>;
