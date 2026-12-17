import {
  type ExtractionResult,
  ExtractionResultSchema,
  INVOICE_STATES,
  type InvoiceState,
  JOB_STATUSES,
  type JobStatus,
} from '@durchschlag/core';

import { UUID, type Tx } from './db.js';

// Intake (ADR-0013): the uploaded document, its convert job and the invoice created from it.
//  - worker side, inside `withJob` of a `convert` job: `readDocument`, `createIntakeInvoice`, `setInvoiceStatus`.
//    Row level security lets the worker touch only the invoice of the document named in the job it holds.
//  - app side, inside `withTenant`: `readDocument` and `getIntakeStatus` (polling of the upload screen).

export interface DocumentRecord {
  readonly id: string;
  readonly sha256: string;
  readonly mime: string;
  readonly sizeBytes: number;
  readonly displayName: string;
  readonly storageKey: string;
  readonly activeContent: boolean;
  readonly createdAt: Date;
}

function checkId(id: string, what: string): void {
  if (!UUID.test(id)) throw new TypeError(`${what} must be a UUID`);
}

/** The document, or null when it does not exist or is not visible in this transaction. */
export async function readDocument(tx: Tx, id: string): Promise<DocumentRecord | null> {
  checkId(id, 'document id');
  const r = await tx.query<{
    id: string;
    sha256: string;
    mime: string;
    size_bytes: string;
    display_name: string;
    storage_key: string;
    active_content: boolean;
    created_at: Date;
  }>(
    `SELECT id, sha256, mime, size_bytes, display_name, storage_key, active_content, created_at
       FROM documents WHERE id = $1`,
    [id],
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    sha256: row.sha256,
    mime: row.mime,
    sizeBytes: Number(row.size_bytes),
    displayName: row.display_name,
    storageKey: row.storage_key,
    activeContent: row.active_content,
    createdAt: row.created_at,
  };
}

export interface IntakeInvoice {
  readonly id: string;
  readonly status: InvoiceState;
  /** False when the invoice of this document already existed (the job ran before). */
  readonly created: boolean;
}

function toState(value: string): InvoiceState {
  const state = INVOICE_STATES.find((s) => s === value);
  if (!state) throw new Error('invoice status unknown to packages/core');
  return state;
}

/**
 * Creates the invoice of an uploaded document in state `uploaded`, without a draft. Idempotent: one invoice per
 * document (UNIQUE), a second call returns the existing one with its current status.
 */
export async function createIntakeInvoice(
  tx: Tx,
  input: { readonly documentId: string; readonly extraction: ExtractionResult },
): Promise<IntakeInvoice> {
  checkId(input.documentId, 'document id');
  const extraction = ExtractionResultSchema.parse(input.extraction);
  const inserted = await tx.query<{ id: string; status: string }>(
    `INSERT INTO invoices (tenant_id, document_type, source_document_id, extraction)
     VALUES (app.current_tenant_id(), '380', $1, $2)
     ON CONFLICT (tenant_id, source_document_id) DO NOTHING
     RETURNING id, status`,
    [input.documentId, extraction],
  );
  const row = inserted.rows[0];
  if (row) return { id: row.id, status: toState(row.status), created: true };
  const existing = await tx.query<{ id: string; status: string }>(
    'SELECT id, status FROM invoices WHERE source_document_id = $1',
    [input.documentId],
  );
  const found = existing.rows[0];
  if (!found) throw new Error('createIntakeInvoice: the invoice exists but is not visible');
  return { id: found.id, status: toState(found.status), created: false };
}

/** The invoice created from a document, or null (not created yet, or not visible in this transaction). */
export async function intakeInvoiceOf(
  tx: Tx,
  documentId: string,
): Promise<{ id: string; status: InvoiceState } | null> {
  checkId(documentId, 'document id');
  const r = await tx.query<{ id: string; status: string }>(
    'SELECT id, status FROM invoices WHERE source_document_id = $1',
    [documentId],
  );
  const row = r.rows[0];
  return row ? { id: row.id, status: toState(row.status) } : null;
}

/**
 * Compare-and-set of the status: changes it only while it is still `from`. Returns false when it was not (another
 * attempt moved it already). The caller computes `to` with the core state machine; the database guard enforces
 * the same transitions (migration 0003).
 */
export async function setInvoiceStatus(
  tx: Tx,
  id: string,
  from: InvoiceState,
  to: InvoiceState,
): Promise<boolean> {
  checkId(id, 'invoice id');
  const r = await tx.query('UPDATE invoices SET status = $3 WHERE id = $1 AND status = $2', [
    id,
    from,
    to,
  ]);
  return r.rowCount === 1;
}

export interface IntakeStatus {
  readonly document: DocumentRecord;
  readonly job: {
    readonly id: string;
    readonly status: JobStatus;
    /** Short code of the last failure (never a message). */
    readonly lastError: string | null;
  } | null;
  readonly invoice: { readonly id: string; readonly status: InvoiceState } | null;
}

/**
 * Where the upload of a document stands: its newest pipeline job (the extract job once the convert job created it,
 * else the convert job) and its invoice. Null when the document is not visible.
 */
export async function getIntakeStatus(tx: Tx, documentId: string): Promise<IntakeStatus | null> {
  const document = await readDocument(tx, documentId);
  if (!document) return null;
  const job = await tx.query<{ id: string; status: string; last_error: string | null }>(
    `SELECT id, status, last_error FROM jobs
      WHERE (type = 'convert' AND dedupe_key = $1) OR (type = 'extract' AND dedupe_key = $2)
      ORDER BY (type = 'extract') DESC LIMIT 1`,
    [convertDedupeKey(documentId), `extract:${documentId}`],
  );
  const invoice = await tx.query<{ id: string; status: string }>(
    'SELECT id, status FROM invoices WHERE source_document_id = $1',
    [documentId],
  );
  const j = job.rows[0];
  const i = invoice.rows[0];
  const jobStatus = j ? JOB_STATUSES.find((s) => s === j.status) : undefined;
  return {
    document,
    job: j && jobStatus ? { id: j.id, status: jobStatus, lastError: j.last_error } : null,
    invoice: i ? { id: i.id, status: toState(i.status) } : null,
  };
}

/** The dedupe key of the convert job of a document: one conversion per document. */
export const convertDedupeKey = (documentId: string): string => `convert:${documentId}`;
