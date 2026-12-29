import {
  DOCUMENT_TYPE_CODES,
  INVOICE_STATES,
  type DocumentTypeCode,
  type InvoiceState,
} from '@durchschlag/core';

import { calendarDate } from './dates.js';
import { UUID, type Tx } from './db.js';

// Invoice list, dashboard, duplicate warnings (ADR-0018). Every query runs inside `withTenant`, so RLS hides
// other companies. Keyset pagination: never OFFSET.

export const LIST_PAGE_SIZE = 50;

export const LIST_SORTS = ['date', 'number', 'total'] as const;
export type ListSort = (typeof LIST_SORTS)[number];

export interface InvoiceListQuery {
  readonly q?: string;
  readonly status?: InvoiceState;
  readonly documentType?: DocumentTypeCode;
  readonly from?: string;
  readonly to?: string;
  readonly format?: 'zugferd' | 'xrechnung';
  readonly sort?: ListSort;
  readonly dir?: 'asc' | 'desc';
  readonly after?: string;
}

export interface InvoiceListRow {
  readonly id: string;
  readonly status: InvoiceState;
  readonly documentType: DocumentTypeCode;
  readonly invoiceNumber: string | null;
  readonly buyerName: string | null;
  readonly sortDate: string;
  readonly taxInclusive: number | null;
  readonly withXrechnung: boolean;
}

export interface InvoiceListPage {
  readonly rows: InvoiceListRow[];
  readonly next: string | null;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function likeEscape(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function encodeCursor(parts: readonly string[]): string {
  return Buffer.from(parts.join('\t'), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): string[] | null {
  try {
    const text = Buffer.from(cursor, 'base64url').toString('utf8');
    const parts = text.split('\t');
    return parts.length >= 2 ? parts : null;
  } catch {
    return null;
  }
}

function asDate(value: Date | string): string {
  return calendarDate(value);
}

/** One page of the tenant's invoices. */
export async function listInvoices(tx: Tx, query: InvoiceListQuery): Promise<InvoiceListPage> {
  const sort = LIST_SORTS.find((s) => s === query.sort) ?? 'date';
  const dir = query.dir === 'asc' ? 'asc' : 'desc';
  const cmp = dir === 'desc' ? '<' : '>';
  const order = dir === 'desc' ? 'DESC' : 'ASC';
  const params: unknown[] = [];
  const where: string[] = ['TRUE'];

  if (query.status && INVOICE_STATES.includes(query.status)) {
    params.push(query.status);
    where.push(`status = $${String(params.length)}`);
  }
  if (query.documentType && DOCUMENT_TYPE_CODES.includes(query.documentType)) {
    params.push(query.documentType);
    where.push(`document_type = $${String(params.length)}`);
  }
  if (query.from && ISO_DATE.test(query.from)) {
    params.push(query.from);
    where.push(`sort_date >= $${String(params.length)}::date`);
  }
  if (query.to && ISO_DATE.test(query.to)) {
    params.push(query.to);
    where.push(`sort_date <= $${String(params.length)}::date`);
  }
  if (query.format === 'xrechnung') where.push('with_xrechnung = true');
  if (query.format === 'zugferd') where.push('with_xrechnung = false');
  const q = query.q?.trim() ?? '';
  if (q.length > 0 && q.length <= 100) {
    params.push(`%${likeEscape(q)}%`);
    where.push(
      `(invoice_number ILIKE $${String(params.length)} ESCAPE '\\' OR (draft -> 'buyer' ->> 'name') ILIKE $${String(params.length)} ESCAPE '\\')`,
    );
  }

  const cursor = query.after ? decodeCursor(query.after) : null;
  if (cursor) {
    if (sort === 'date' && ISO_DATE.test(cursor[0] ?? '') && UUID.test(cursor[1] ?? '')) {
      params.push(cursor[0], cursor[1]);
      where.push(
        `(sort_date, id) ${cmp} ($${String(params.length - 1)}::date, $${String(params.length)}::uuid)`,
      );
    } else if (sort === 'number' && UUID.test(cursor[1] ?? '')) {
      params.push(cursor[0] ?? '', cursor[1]);
      where.push(
        `(COALESCE(invoice_number, ''), id) ${cmp} ($${String(params.length - 1)}, $${String(params.length)}::uuid)`,
      );
    } else if (sort === 'total' && UUID.test(cursor[1] ?? '')) {
      params.push(cursor[0] === '' ? null : cursor[0], cursor[1]);
      where.push(
        `(tax_inclusive, id) ${cmp} ($${String(params.length - 1)}::bigint, $${String(params.length)}::uuid)`,
      );
    }
  }

  const sortSql =
    sort === 'number'
      ? `COALESCE(invoice_number, '') ${order}, id ${order}`
      : sort === 'total'
        ? `tax_inclusive ${order} NULLS LAST, id ${order}`
        : `sort_date ${order}, id ${order}`;

  params.push(LIST_PAGE_SIZE + 1);
  const r = await tx.query<{
    id: string;
    status: string;
    document_type: string;
    invoice_number: string | null;
    buyer_name: string | null;
    sort_date: Date | string;
    tax_inclusive: string | null;
    with_xrechnung: boolean;
  }>(
    `SELECT id, status, document_type, invoice_number, draft -> 'buyer' ->> 'name' AS buyer_name,
            sort_date, tax_inclusive, with_xrechnung
       FROM invoices
      WHERE ${where.join(' AND ')}
      ORDER BY ${sortSql}
      LIMIT $${String(params.length)}`,
    params,
  );

  const extra = r.rows.length > LIST_PAGE_SIZE;
  const slice = extra ? r.rows.slice(0, LIST_PAGE_SIZE) : r.rows;
  const rows: InvoiceListRow[] = slice.map((row) => ({
    id: row.id,
    status: INVOICE_STATES.find((s) => s === row.status) ?? 'uploaded',
    documentType: DOCUMENT_TYPE_CODES.find((d) => d === row.document_type) ?? '380',
    invoiceNumber: row.invoice_number,
    buyerName: row.buyer_name,
    sortDate: asDate(row.sort_date),
    taxInclusive: row.tax_inclusive === null ? null : Number(row.tax_inclusive),
    withXrechnung: row.with_xrechnung,
  }));
  const last = slice[slice.length - 1];
  let next: string | null = null;
  if (extra && last) {
    if (sort === 'number') next = encodeCursor([last.invoice_number ?? '', last.id]);
    else if (sort === 'total') next = encodeCursor([last.tax_inclusive ?? '', last.id]);
    else next = encodeCursor([asDate(last.sort_date), last.id]);
  }
  return { rows, next };
}

export interface DashboardStats {
  /** Finalized invoices (380) of the month, corrections not counted. */
  readonly finalizedCount: number;
  /** Finalized corrections (381) of the month. */
  readonly correctionCount: number;
  /** Revenue of the month: sum of the 380 minus sum of the 381 (both are stored positive, EN 16931). */
  readonly finalizedGrossCents: number;
  readonly inReview: number;
  readonly validationFailed: number;
  /**
   * Invoices (380) of the month behind the average below. A correction is made and finalized in one go and says nothing
   * about the work, and the prepared invoices of a demo sandbox were finalized by a program: neither counts.
   */
  readonly processedCount: number;
  readonly avgUploadToFinalizedMs: number | null;
}

/** Month figures of the current tenant, computed in SQL. */
export async function dashboardStats(tx: Tx): Promise<DashboardStats> {
  const r = await tx.query<{
    finalized_count: string;
    correction_count: string;
    finalized_gross: string | null;
    in_review: string;
    validation_failed: string;
    processed_count: string;
    avg_ms: string | null;
  }>(
    `WITH month AS (
       SELECT date_trunc('month', (now() AT TIME ZONE 'Europe/Berlin')) AS start
     ), f AS (
       -- A correction (381) is stored with positive amounts, so revenue subtracts it: a cancelled 380 and its
       -- 381 net to zero. Invoices and corrections are counted apart.
       SELECT
         count(*) FILTER (WHERE i.document_type = '380') AS finalized_count,
         count(*) FILTER (WHERE i.document_type = '381') AS correction_count,
         COALESCE(sum(CASE WHEN i.document_type = '381' THEN -i.tax_inclusive ELSE i.tax_inclusive END), 0)
           AS finalized_gross
         FROM invoices i, month m
        WHERE i.status IN ('finalized', 'sent', 'cancelled')
          AND i.invoice_number IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM audit_log a
             WHERE a.target_type = 'invoice' AND a.target_id = i.id
               AND a.action = 'invoice.finalized'
               AND to_timestamp(a.at_ms / 1000.0) AT TIME ZONE 'Europe/Berlin' >= m.start
          )
     ), processed AS (
       SELECT EXTRACT(EPOCH FROM (to_timestamp(fin.at_ms / 1000.0) - i.created_at)) * 1000 AS ms
         FROM invoices i
         JOIN audit_log fin ON fin.target_type = 'invoice' AND fin.target_id = i.id
                           AND fin.action = 'invoice.finalized'
         CROSS JOIN month m
        WHERE i.document_type = '380' AND to_timestamp(fin.at_ms / 1000.0) AT TIME ZONE 'Europe/Berlin' >= m.start
        ORDER BY fin.seq DESC
        -- A sandbox: only the visitor's own, which are the latest. No row (a real company) means no limit.
        LIMIT (SELECT own_invoices FROM app.demo_sandbox())
     )
     SELECT
       f.finalized_count, f.correction_count, f.finalized_gross,
       (SELECT count(*) FROM invoices WHERE status = 'in_review') AS in_review,
       (SELECT count(*) FROM invoices WHERE status = 'validation_failed') AS validation_failed,
       (SELECT count(*) FROM processed) AS processed_count,
       (SELECT avg(ms) FROM processed) AS avg_ms
     FROM f`,
  );
  const row = r.rows[0];
  return {
    finalizedCount: Number(row?.finalized_count ?? 0),
    correctionCount: Number(row?.correction_count ?? 0),
    finalizedGrossCents: Number(row?.finalized_gross ?? 0),
    inReview: Number(row?.in_review ?? 0),
    validationFailed: Number(row?.validation_failed ?? 0),
    processedCount: Number(row?.processed_count ?? 0),
    avgUploadToFinalizedMs: row?.avg_ms == null ? null : Math.round(Number(row.avg_ms)),
  };
}

export interface DuplicateHit {
  readonly id: string;
  readonly invoiceNumber: string | null;
  readonly printedNumber: string | null;
  readonly buyerName: string | null;
  readonly sortDate: string;
  readonly reason: 'printed_number' | 'gross_total';
}

/** Other invoices of this tenant that look like duplicates of `invoiceId`. Never includes the invoice itself. */
export async function findDuplicateInvoices(tx: Tx, invoiceId: string): Promise<DuplicateHit[]> {
  if (!UUID.test(invoiceId)) throw new TypeError('invoice id must be a UUID');
  const r = await tx.query<{
    id: string;
    invoice_number: string | null;
    printed_number: string | null;
    buyer_name: string | null;
    sort_date: Date | string;
    reason: 'printed_number' | 'gross_total';
  }>(
    `WITH me AS (
       SELECT id, printed_number, invoice_number, tax_inclusive, sort_date,
              lower(btrim(draft -> 'buyer' ->> 'name')) AS buyer
         FROM invoices WHERE id = $1
     )
     SELECT o.id, o.invoice_number, o.printed_number,
            o.draft -> 'buyer' ->> 'name' AS buyer_name, o.sort_date,
            'printed_number'::text AS reason
       FROM invoices o, me
      WHERE o.id <> me.id
        AND me.buyer IS NOT NULL AND me.buyer <> ''
        AND lower(btrim(o.draft -> 'buyer' ->> 'name')) = me.buyer
        AND COALESCE(NULLIF(btrim(me.printed_number), ''), me.invoice_number) IS NOT NULL
        AND (
          (o.printed_number IS NOT NULL AND o.printed_number = me.printed_number)
          OR (o.invoice_number IS NOT NULL AND o.invoice_number = COALESCE(me.printed_number, me.invoice_number))
        )
     UNION
     SELECT o.id, o.invoice_number, o.printed_number,
            o.draft -> 'buyer' ->> 'name' AS buyer_name, o.sort_date,
            'gross_total'::text AS reason
       FROM invoices o, me
      WHERE o.id <> me.id
        AND me.buyer IS NOT NULL AND me.buyer <> ''
        AND me.tax_inclusive IS NOT NULL
        AND o.tax_inclusive = me.tax_inclusive
        AND lower(btrim(o.draft -> 'buyer' ->> 'name')) = me.buyer
        AND o.sort_date BETWEEN me.sort_date - 30 AND me.sort_date + 30
     ORDER BY sort_date DESC, id`,
    [invoiceId],
  );
  return r.rows.map((row) => ({
    id: row.id,
    invoiceNumber: row.invoice_number,
    printedNumber: row.printed_number,
    buyerName: row.buyer_name,
    sortDate: asDate(row.sort_date),
    reason: row.reason,
  }));
}

export async function documentUploadInfo(
  tx: Tx,
  documentId: string,
): Promise<{ uploadedAt: Date; invoiceId: string | null } | null> {
  if (!UUID.test(documentId)) throw new TypeError('document id must be a UUID');
  const r = await tx.query<{ created_at: Date; invoice_id: string | null }>(
    `SELECT d.created_at, i.id AS invoice_id
       FROM documents d
       LEFT JOIN invoices i ON i.source_document_id = d.id
      WHERE d.id = $1`,
    [documentId],
  );
  const row = r.rows[0];
  return row ? { uploadedAt: row.created_at, invoiceId: row.invoice_id } : null;
}
