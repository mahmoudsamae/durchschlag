import {
  type DocumentTypeCode,
  type InvoiceDraft,
  InvoiceDraftSchema,
  type Totals,
} from '@durchschlag/core';

import { UUID, type Tx } from './db.js';

// From review to archive (ADR-0017): confirming a review, the validation verdicts, number ranges, corrections and the
// stored artifacts. Everything runs inside `withTenant` (the web app) or `withJob` (the worker); the database decides
// who may do what (row level security, the status guard, the functions of migrations 0010 to 0012).

function checkId(id: string, what: string): void {
  if (!UUID.test(id)) throw new TypeError(`${what} must be a UUID`);
}

/** Why `app.finalize_invoice` refused. The codes are part of the contract with the UI texts. */
export const FINALIZE_REFUSALS = [
  'future_date',
  'date_before_last',
  'no_master_data',
  'master_data_changed',
  'original_not_cancellable',
  'preceding_mismatch',
] as const;
export type FinalizeRefusal = (typeof FINALIZE_REFUSALS)[number];

export class FinalizeRefusedError extends Error {
  override name = 'FinalizeRefusedError';
  constructor(readonly code: FinalizeRefusal) {
    super(`finalize refused: ${code}`);
  }
}

/** The refusal behind a database error of `app.finalize_invoice`, or undefined when it is something else. */
export function finalizeRefusal(error: unknown): FinalizeRefusal | undefined {
  const message = error instanceof Error ? error.message : '';
  const m = /^finalize_refused:([a-z_]+)$/.exec(message);
  return FINALIZE_REFUSALS.find((c) => c === m?.[1]);
}

const toColumnTotals = (t: Totals): unknown[] => [
  t.lineTotal,
  t.allowanceTotal,
  t.chargeTotal,
  t.taxExclusive,
  t.taxTotal,
  t.taxInclusive,
  t.prepaid,
  t.roundingAmount,
  t.payable,
];

/**
 * Review confirmed: stores the draft and its totals and moves `in_review` to `reviewed` in ONE update (the stamp
 * `reviewed_by`, `reviewed_at`, `review_round` is set by the database from the transaction context). False when the
 * invoice is not in review (a double click, or someone else moved it).
 */
export async function confirmReview(
  tx: Tx,
  id: string,
  draft: InvoiceDraft,
  totals: Totals,
  /** XRechnung in addition to the ZUGFeRD PDF (decided by core's `wantsXrechnung`); locked from here on. */
  withXrechnung = false,
  /** The customer of the register (ADR-0020); null removes the link, undefined leaves it. */
  customerId?: string | null,
): Promise<boolean> {
  checkId(id, 'invoice id');
  if (typeof customerId === 'string') checkId(customerId, 'customer id');
  const parsed = InvoiceDraftSchema.parse(draft);
  const r = await tx.query(
    `UPDATE invoices
        SET draft = $2, document_type = $3, status = 'reviewed', with_xrechnung = $13,
            line_total = $4, allowance_total = $5, charge_total = $6, tax_exclusive = $7, tax_total = $8,
            tax_inclusive = $9, prepaid = $10, rounding_amount = $11, payable = $12,
            customer_id = CASE WHEN $14 THEN $15::uuid ELSE customer_id END
      WHERE id = $1 AND status = 'in_review'`,
    [
      id,
      parsed,
      parsed.documentType,
      ...toColumnTotals(totals),
      withXrechnung,
      customerId !== undefined,
      customerId ?? null,
    ],
  );
  return r.rowCount === 1;
}

/**
 * Saves the draft without confirming (the reviewer's work in progress). Only while the invoice is in review. The
 * totals stay as they are until the review is confirmed.
 */
export async function saveReviewDraft(tx: Tx, id: string, draft: InvoiceDraft): Promise<boolean> {
  checkId(id, 'invoice id');
  const parsed = InvoiceDraftSchema.parse(draft);
  const r = await tx.query(
    `UPDATE invoices SET draft = $2, document_type = $3 WHERE id = $1 AND status = 'in_review'`,
    [id, parsed, parsed.documentType],
  );
  return r.rowCount === 1;
}

/** `validation_failed` -> `in_review`: the reviewer fixes what the validation found. */
export async function returnToReview(tx: Tx, id: string): Promise<boolean> {
  checkId(id, 'invoice id');
  const r = await tx.query(
    `UPDATE invoices SET status = 'in_review' WHERE id = $1 AND status = 'validation_failed'`,
    [id],
  );
  return r.rowCount === 1;
}

/** `failed` (validation could not run) -> `reviewed`: the validation runs again. */
export async function retryValidation(tx: Tx, id: string): Promise<boolean> {
  checkId(id, 'invoice id');
  const r = await tx.query(
    `UPDATE invoices SET status = 'reviewed', failed_origin = NULL
      WHERE id = $1 AND status = 'failed' AND failed_origin = 'reviewed'`,
    [id],
  );
  return r.rowCount === 1;
}

/** `finalized` -> `sent`, by hand. No mail is sent (ADR-0017). */
export async function markSent(tx: Tx, id: string): Promise<boolean> {
  checkId(id, 'invoice id');
  const r = await tx.query(
    `UPDATE invoices SET status = 'sent' WHERE id = $1 AND status = 'finalized'`,
    [id],
  );
  return r.rowCount === 1;
}

/** The number the next finalization of this invoice would get (a preview, not a reservation), or null. */
export async function peekNextNumber(tx: Tx, id: string): Promise<string | null> {
  checkId(id, 'invoice id');
  const r = await tx.query<{ n: string | null }>('SELECT app.peek_next_number($1) AS n', [id]);
  return r.rows[0]?.n ?? null;
}

// --- validations (worker writes, everyone reads) -------------------------------------------------------------------

export interface ValidationRecord {
  readonly round: number;
  readonly outcome: 'passed' | 'rejected';
  readonly findings: readonly unknown[];
  readonly createdAt: Date;
}

/**
 * The verdict of the validation job for the current review round. `masterUpdatedAt` is the `updated_at` of the master
 * data the job built the invoice with, AS TEXT (a JavaScript Date would cut the microseconds). Idempotent: a second
 * verdict for the same round is ignored; returns false then.
 */
export async function recordValidation(
  tx: Tx,
  input: {
    readonly invoiceId: string;
    readonly round: number;
    readonly outcome: 'passed' | 'rejected';
    readonly findings: readonly unknown[];
    readonly masterUpdatedAt: string;
  },
): Promise<boolean> {
  checkId(input.invoiceId, 'invoice id');
  const r = await tx.query(
    `INSERT INTO invoice_validations (tenant_id, invoice_id, round, outcome, findings, master_updated_at)
     VALUES (app.current_tenant_id(), $1, $2, $3, $4, $5::timestamptz)
     ON CONFLICT (tenant_id, invoice_id, round) DO NOTHING`,
    [
      input.invoiceId,
      input.round,
      input.outcome,
      JSON.stringify(input.findings),
      input.masterUpdatedAt,
    ],
  );
  return r.rowCount === 1;
}

/** The newest validation verdict of an invoice, or null. */
export async function latestValidation(
  tx: Tx,
  invoiceId: string,
): Promise<ValidationRecord | null> {
  checkId(invoiceId, 'invoice id');
  const r = await tx.query<{
    round: number;
    outcome: 'passed' | 'rejected';
    findings: unknown[];
    created_at: Date;
  }>(
    `SELECT round, outcome, findings, created_at FROM invoice_validations
      WHERE invoice_id = $1 ORDER BY round DESC LIMIT 1`,
    [invoiceId],
  );
  const row = r.rows[0];
  return row
    ? { round: row.round, outcome: row.outcome, findings: row.findings, createdAt: row.created_at }
    : null;
}

/** The master data and its `updated_at` as text (microseconds kept), read by the validation job. */
export async function readMasterForValidation(
  tx: Tx,
): Promise<{ master: unknown; updatedAt: string } | null> {
  const r = await tx.query<{ master: unknown; updated_at: string }>(
    'SELECT master, updated_at::text AS updated_at FROM tenant_master_data',
  );
  const row = r.rows[0];
  return row ? { master: row.master, updatedAt: row.updated_at } : null;
}

/** The validation job moves the invoice: `reviewed` to `validated` or `validation_failed`, or to `failed`. */
export async function settleValidation(
  tx: Tx,
  id: string,
  to: 'validated' | 'validation_failed' | 'failed',
): Promise<boolean> {
  checkId(id, 'invoice id');
  const r =
    to === 'failed'
      ? await tx.query(
          `UPDATE invoices SET status = 'failed', failed_origin = 'reviewed' WHERE id = $1 AND status = 'reviewed'`,
          [id],
        )
      : await tx.query(`UPDATE invoices SET status = $2 WHERE id = $1 AND status = 'reviewed'`, [
          id,
          to,
        ]);
  return r.rowCount === 1;
}

// --- number ranges --------------------------------------------------------------------------------------------------

export interface NumberRanges {
  readonly prefixes: readonly {
    readonly kind: DocumentTypeCode;
    readonly validFromYear: number;
    readonly prefix: string;
  }[];
  readonly starts: readonly {
    readonly kind: DocumentTypeCode;
    readonly year: number;
    readonly firstNumber: number;
  }[];
  /** Years with numbers already issued, per range: prefix and start changes are locked there. */
  readonly counters: readonly {
    readonly kind: DocumentTypeCode;
    readonly year: number;
    readonly lastNumber: number;
  }[];
}

const KIND = (value: string): DocumentTypeCode => {
  if (value === '380' || value === '381') return value;
  throw new Error('unknown number range');
};

export async function getNumberRanges(tx: Tx): Promise<NumberRanges> {
  const prefixes = await tx.query<{ kind: string; valid_from_year: number; prefix: string }>(
    'SELECT kind, valid_from_year, prefix FROM number_range_prefixes ORDER BY kind, valid_from_year',
  );
  const starts = await tx.query<{ kind: string; year: number; first_number: number }>(
    'SELECT kind, year, first_number FROM number_range_starts ORDER BY kind, year',
  );
  const counters = await tx.query<{ kind: string; year: number; last_number: number }>(
    'SELECT kind, year, last_number FROM invoice_counters ORDER BY kind, year',
  );
  return {
    prefixes: prefixes.rows.map((r) => ({
      kind: KIND(r.kind),
      validFromYear: r.valid_from_year,
      prefix: r.prefix,
    })),
    starts: starts.rows.map((r) => ({
      kind: KIND(r.kind),
      year: r.year,
      firstNumber: r.first_number,
    })),
    counters: counters.rows.map((r) => ({
      kind: KIND(r.kind),
      year: r.year,
      lastNumber: r.last_number,
    })),
  };
}

/** The prefix a range uses in a year (the database function that numbering itself uses). */
export async function rangePrefix(tx: Tx, kind: DocumentTypeCode, year: number): Promise<string> {
  const r = await tx.query<{ p: string }>(
    'SELECT app.range_prefix(app.current_tenant_id(), $1, $2) AS p',
    [kind, year],
  );
  return r.rows[0]?.p ?? '';
}

export type RangeChange = 'ok' | 'numbers_exist' | 'same_prefix';

/** Owner only. Refused once numbers of that range exist in the year or later. */
export async function setRangePrefix(
  tx: Tx,
  kind: DocumentTypeCode,
  fromYear: number,
  prefix: string,
): Promise<RangeChange> {
  const r = await tx.query<{ r: RangeChange }>('SELECT app.set_range_prefix($1, $2, $3) AS r', [
    kind,
    fromYear,
    prefix,
  ]);
  return r.rows[0]?.r ?? 'numbers_exist';
}

/** Owner only. Refused once the first number of that range and year is issued. */
export async function setRangeStart(
  tx: Tx,
  kind: DocumentTypeCode,
  year: number,
  firstNumber: number,
): Promise<'ok' | 'numbers_exist'> {
  const r = await tx.query<{ r: 'ok' | 'numbers_exist' }>(
    'SELECT app.set_range_start($1, $2, $3) AS r',
    [kind, year, firstNumber],
  );
  return r.rows[0]?.r ?? 'numbers_exist';
}

// --- corrections ----------------------------------------------------------------------------------------------------

/** The correction draft (381) of a finalized or sent invoice; idempotent. Returns its id. */
export async function createCorrection(tx: Tx, original: string, reason: string): Promise<string> {
  checkId(original, 'invoice id');
  const r = await tx.query<{ id: string }>('SELECT app.create_correction($1, $2) AS id', [
    original,
    reason,
  ]);
  const id = r.rows[0]?.id;
  if (!id) throw new Error('create_correction returned no id');
  return id;
}

/** A new draft copied from a cancelled invoice; idempotent. Returns its id. */
export async function createReissue(tx: Tx, original: string): Promise<string> {
  checkId(original, 'invoice id');
  const r = await tx.query<{ id: string }>('SELECT app.create_reissue($1) AS id', [original]);
  const id = r.rows[0]?.id;
  if (!id) throw new Error('create_reissue returned no id');
  return id;
}

/** The invoices linked to this one: the correction that cancels it, the invoice it corrects, its reissue. */
export interface InvoiceLinks {
  readonly correction: { readonly id: string; readonly number: string | null } | null;
  readonly corrects: { readonly id: string; readonly number: string | null } | null;
  readonly reissue: { readonly id: string; readonly number: string | null } | null;
  readonly reissueOf: { readonly id: string; readonly number: string | null } | null;
}

export async function getInvoiceLinks(tx: Tx, id: string): Promise<InvoiceLinks> {
  checkId(id, 'invoice id');
  const r = await tx.query<{ rel: string; id: string; number: string | null }>(
    `SELECT 'correction' AS rel, c.id, c.invoice_number AS number FROM invoices c WHERE c.corrects_invoice_id = $1
     UNION ALL SELECT 'corrects', o.id, o.invoice_number FROM invoices i JOIN invoices o ON o.id = i.corrects_invoice_id WHERE i.id = $1
     UNION ALL SELECT 'reissue', n.id, n.invoice_number FROM invoices n WHERE n.reissue_of_invoice_id = $1
     UNION ALL SELECT 'reissueOf', o.id, o.invoice_number FROM invoices i JOIN invoices o ON o.id = i.reissue_of_invoice_id WHERE i.id = $1`,
    [id],
  );
  const pick = (rel: string) => {
    const row = r.rows.find((x) => x.rel === rel);
    return row ? { id: row.id, number: row.number } : null;
  };
  return {
    correction: pick('correction'),
    corrects: pick('corrects'),
    reissue: pick('reissue'),
    reissueOf: pick('reissueOf'),
  };
}

// --- artifacts ------------------------------------------------------------------------------------------------------

export interface ArtifactRecord {
  readonly id: string;
  readonly invoiceId: string;
  readonly kind: 'xml' | 'pdf';
  readonly format: 'xrechnung' | 'zugferd';
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly storageKey: string;
  readonly createdAt: Date;
}

interface ArtifactRow {
  id: string;
  invoice_id: string;
  kind: 'xml' | 'pdf';
  format: 'xrechnung' | 'zugferd';
  sha256: string;
  size_bytes: string;
  storage_key: string;
  created_at: Date;
}

const toArtifact = (row: ArtifactRow): ArtifactRecord => ({
  id: row.id,
  invoiceId: row.invoice_id,
  kind: row.kind,
  format: row.format,
  sha256: row.sha256,
  sizeBytes: Number(row.size_bytes),
  storageKey: row.storage_key,
  createdAt: row.created_at,
});

const ARTIFACT_COLUMNS =
  'id, invoice_id, kind, format, sha256, size_bytes, storage_key, created_at';

export async function listArtifacts(tx: Tx, invoiceId: string): Promise<ArtifactRecord[]> {
  checkId(invoiceId, 'invoice id');
  const r = await tx.query<ArtifactRow>(
    `SELECT ${ARTIFACT_COLUMNS} FROM invoice_artifacts WHERE invoice_id = $1 ORDER BY kind`,
    [invoiceId],
  );
  return r.rows.map(toArtifact);
}

export async function getArtifact(tx: Tx, id: string): Promise<ArtifactRecord | null> {
  checkId(id, 'artifact id');
  const r = await tx.query<ArtifactRow>(
    `SELECT ${ARTIFACT_COLUMNS} FROM invoice_artifacts WHERE id = $1`,
    [id],
  );
  const row = r.rows[0];
  return row ? toArtifact(row) : null;
}

/** Worker: records a stored artifact. Idempotent per invoice and kind (a retry stores the same bytes again). */
export async function insertArtifact(
  tx: Tx,
  input: {
    readonly invoiceId: string;
    readonly kind: 'xml' | 'pdf';
    readonly format: 'xrechnung' | 'zugferd';
    readonly sha256: string;
    readonly sizeBytes: number;
    readonly storageKey: string;
  },
): Promise<void> {
  checkId(input.invoiceId, 'invoice id');
  await tx.query(
    `INSERT INTO invoice_artifacts (tenant_id, invoice_id, kind, format, sha256, size_bytes, storage_key)
     VALUES (app.current_tenant_id(), $1, $2, $3, $4, $5, $6)
     ON CONFLICT (tenant_id, invoice_id, kind) DO NOTHING`,
    [input.invoiceId, input.kind, input.format, input.sha256, input.sizeBytes, input.storageKey],
  );
}

/** Worker: `pending` -> `ready` (the database requires both files) or `failed`. False when nothing changed. */
export async function setArtifactsStatus(
  tx: Tx,
  invoiceId: string,
  to: 'ready' | 'failed',
): Promise<boolean> {
  checkId(invoiceId, 'invoice id');
  const r = await tx.query(
    `UPDATE invoices SET artifacts_status = $2 WHERE id = $1 AND artifacts_status = 'pending'`,
    [invoiceId, to],
  );
  return r.rowCount === 1;
}

/** "Erneut erzeugen": `failed` -> `pending`; the caller enqueues the render job. */
export async function retryArtifacts(tx: Tx, invoiceId: string): Promise<boolean> {
  checkId(invoiceId, 'invoice id');
  const r = await tx.query(
    `UPDATE invoices SET artifacts_status = 'pending' WHERE id = $1 AND artifacts_status = 'failed'`,
    [invoiceId],
  );
  return r.rowCount === 1;
}
