import {
  type Cents,
  cents,
  type DocumentTypeCode,
  DOCUMENT_TYPE_CODES,
  type ExtractionResult,
  ExtractionResultSchema,
  INVOICE_STATES,
  type InvoiceDraft,
  InvoiceDraftSchema,
  type InvoiceState,
  type TenantMasterData,
  TenantMasterDataSchema,
} from '@durchschlag/core';

import { calendarDate } from './dates.js';
import type { Tx } from './db.js';
import { FinalizeRefusedError, finalizeRefusal } from './finalize.js';

// Invoice rows. The `draft` column is validated with the core contract on every write AND every read: the
// database only checks that it is a JSON object (ADR-0008). The tenant comes from the transaction context, never
// from a parameter, so code cannot write into another tenant by passing the wrong id.

export class InvalidDraftError extends Error {
  override name = 'InvalidDraftError';
  constructor(readonly issues: readonly { path: string; message: string }[]) {
    super(
      `invalid invoice draft: ${issues.map((i) => `${i.path || '(root)'}: ${i.message}`).join('; ')}`,
    );
  }
}

/** Document totals BT-106 .. BT-115 as stored (the VAT breakdown is not stored yet). */
export interface InvoiceTotals {
  readonly lineTotal: Cents;
  readonly allowanceTotal: Cents;
  readonly chargeTotal: Cents;
  readonly taxExclusive: Cents;
  readonly taxTotal: Cents;
  readonly taxInclusive: Cents;
  readonly prepaid: Cents;
  readonly roundingAmount: Cents;
  readonly payable: Cents;
}

export interface InvoiceRecord {
  readonly tenantId: string;
  readonly id: string;
  readonly status: InvoiceState;
  readonly failedOrigin: 'extracting' | 'reviewed' | null;
  readonly invoiceNumber: string | null;
  readonly numberYear: number | null;
  readonly documentType: DocumentTypeCode;
  readonly customerId: string | null;
  /** Set at finalization: XML and PDF are generated after the commit (ADR-0005). */
  readonly artifactsStatus: 'pending' | 'ready' | 'failed' | null;
  /** The cancellation document (381) that cancels this invoice. */
  readonly cancelledByInvoiceId: string | null;
  /** For a correction (381): the invoice it cancels, and the reason the reviewer gave. */
  readonly correctsInvoiceId: string | null;
  readonly correctionReason: string | null;
  /** For a draft made with "Korrigierte Rechnung erstellen": the cancelled invoice it was copied from. */
  readonly reissueOfInvoiceId: string | null;
  /** Who confirmed the review, when, and in which round (0 = not confirmed yet). */
  readonly reviewedBy: string | null;
  readonly reviewedAt: Date | null;
  readonly reviewRound: number;
  /** XRechnung is produced in addition to the ZUGFeRD PDF (chosen at confirmation, locked with the content). */
  readonly withXrechnung: boolean;
  /** The seller as it was at finalization; set by the database, frozen with the invoice. */
  readonly sellerSnapshot: TenantMasterData | null;
  /** NULL until the invoice is reviewed: an uploaded invoice has no draft yet (migration 0005, CHECK). */
  readonly draft: InvoiceDraft | null;
  /** What extraction found (empty for manual entry), validated with the core contract. NULL for typed-in invoices. */
  readonly extraction: ExtractionResult | null;
  /** The uploaded document this invoice came from, or NULL. */
  readonly sourceDocumentId: string | null;
  /** Number printed on the uploaded document. Duplicate detection only; never BT-1. */
  readonly printedNumber: string | null;
  /** Issue date from the draft, else created_at in Europe/Berlin. Used by the list. */
  readonly sortDate: string;
  readonly totals: InvoiceTotals | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseDraft(value: unknown): InvoiceDraft {
  const result = InvoiceDraftSchema.safeParse(value);
  if (!result.success) {
    throw new InvalidDraftError(
      result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  return result.data;
}

function parseExtraction(value: unknown): ExtractionResult {
  const result = ExtractionResultSchema.safeParse(value);
  if (!result.success) throw new Error('invoice extraction does not match the core contract');
  return result.data;
}

/** bigint columns arrive as strings; `cents` throws unless the value is a safe integer. NULL is an error, not 0. */
function toCents(value: string | null): Cents {
  if (value === null)
    throw new Error('a total is NULL although line_total is set (invoices_totals_all_or_none)');
  return cents(Number(value));
}

/** Inserts a new invoice for the tenant of the transaction. Returns its id. Rejects an invalid draft before SQL. */
export async function insertInvoice(tx: Tx, draft: unknown): Promise<string> {
  const parsed = parseDraft(draft);
  const r = await tx.query<{ id: string }>(
    `INSERT INTO invoices (tenant_id, document_type, draft)
     VALUES (app.current_tenant_id(), $1, $2)
     RETURNING id`,
    [parsed.documentType, parsed],
  );
  const id = r.rows[0]?.id;
  if (id === undefined) throw new Error('insert returned no id');
  return id;
}

interface InvoiceRow {
  tenant_id: string;
  id: string;
  status: string;
  failed_origin: string | null;
  invoice_number: string | null;
  number_year: number | null;
  document_type: string;
  customer_id: string | null;
  artifacts_status: string | null;
  cancelled_by_invoice_id: string | null;
  corrects_invoice_id: string | null;
  correction_reason: string | null;
  reissue_of_invoice_id: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  review_round: number;
  with_xrechnung: boolean;
  seller_snapshot: unknown;
  draft: unknown;
  extraction: unknown;
  source_document_id: string | null;
  printed_number: string | null;
  sort_date: Date | string;
  line_total: string | null;
  allowance_total: string | null;
  charge_total: string | null;
  tax_exclusive: string | null;
  tax_total: string | null;
  tax_inclusive: string | null;
  prepaid: string | null;
  rounding_amount: string | null;
  payable: string | null;
  created_at: Date;
  updated_at: Date;
}

/**
 * Finalizes a validated invoice of the transaction's tenant and returns its number (RE-YYYY-NNNN), or null when it
 * is not validated (or already finalized): then no number is taken. Validate the invoice with a placeholder number
 * BEFORE this call and generate XML and PDF AFTER the commit (ADR-0005); `artifacts_status` stays 'pending' until then.
 */
export async function finalizeInvoice(tx: Tx, id: string): Promise<string | null> {
  if (!UUID.test(id)) throw new TypeError('invoice id must be a UUID');
  try {
    const r = await tx.query<{ number: string | null }>(
      'SELECT app.finalize_invoice($1) AS number',
      [id],
    );
    return r.rows[0]?.number ?? null;
  } catch (error) {
    // The refusals of the database ("the date lies in the future", ...) become a typed error with a code.
    const code = finalizeRefusal(error);
    if (code !== undefined) throw new FinalizeRefusedError(code);
    throw error;
  }
}

/** The invoice, or null when it does not exist for the tenant of the transaction. */
export async function getInvoice(tx: Tx, id: string): Promise<InvoiceRecord | null> {
  if (!UUID.test(id)) throw new TypeError('invoice id must be a UUID');
  const r = await tx.query<InvoiceRow>('SELECT * FROM invoices WHERE id = $1', [id]);
  const row = r.rows[0];
  if (row === undefined) return null;

  const status = INVOICE_STATES.find((s) => s === row.status);
  const documentType = DOCUMENT_TYPE_CODES.find((d) => d === row.document_type);
  const failedOrigin =
    row.failed_origin === 'extracting' || row.failed_origin === 'reviewed'
      ? row.failed_origin
      : null;
  if (status === undefined || documentType === undefined) {
    throw new Error(`invoice ${row.id} has a status or document type unknown to packages/core`);
  }

  return {
    tenantId: row.tenant_id,
    id: row.id,
    status,
    failedOrigin,
    invoiceNumber: row.invoice_number,
    numberYear: row.number_year,
    documentType,
    customerId: row.customer_id,
    artifactsStatus:
      row.artifacts_status === 'pending' ||
      row.artifacts_status === 'ready' ||
      row.artifacts_status === 'failed'
        ? row.artifacts_status
        : null,
    cancelledByInvoiceId: row.cancelled_by_invoice_id,
    correctsInvoiceId: row.corrects_invoice_id,
    correctionReason: row.correction_reason,
    reissueOfInvoiceId: row.reissue_of_invoice_id,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    reviewRound: row.review_round,
    withXrechnung: row.with_xrechnung,
    sellerSnapshot:
      row.seller_snapshot === null ? null : TenantMasterDataSchema.parse(row.seller_snapshot),
    draft: row.draft === null ? null : parseDraft(row.draft),
    extraction: row.extraction === null ? null : parseExtraction(row.extraction),
    sourceDocumentId: row.source_document_id,
    printedNumber: row.printed_number,
    sortDate: calendarDate(row.sort_date),
    totals:
      row.line_total === null
        ? null
        : {
            lineTotal: toCents(row.line_total),
            allowanceTotal: toCents(row.allowance_total),
            chargeTotal: toCents(row.charge_total),
            taxExclusive: toCents(row.tax_exclusive),
            taxTotal: toCents(row.tax_total),
            taxInclusive: toCents(row.tax_inclusive),
            prepaid: toCents(row.prepaid),
            roundingAmount: toCents(row.rounding_amount),
            payable: toCents(row.payable),
          },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
