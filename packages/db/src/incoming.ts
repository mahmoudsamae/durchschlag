import {
  INCOMING_DIFFERENCES,
  INCOMING_OUTCOMES,
  INCOMING_STATUSES,
  INCOMING_VERDICTS,
  type IncomingDifference,
  type IncomingInvoice,
  IncomingInvoiceSchema,
  type IncomingOutcome,
  type IncomingRefusalCode,
  type IncomingStatus,
  type IncomingSyntax,
  type IncomingVerdict,
  type IncomingWarning,
  IncomingWarningSchema,
} from '@durchschlag/core';

import { calendarDate } from './dates.js';
import { UUID, type Tx } from './db.js';

// Incoming e-invoices (ADR-0021, migration 0020). Two sides, as everywhere:
//  - app side, inside `withTenant`: register a stored file, read, list, move the status, record views and downloads;
//  - worker side, inside `withJob` of a `receive` or `incoming_validate` job: record what was read and what the
//    validator said. Row level security binds the worker to the document or invoice named in its job.
// What was received is immutable; the database refuses every other change and every delete.

export const INCOMING_PAGE_SIZE = 50;

function checkId(id: string, what: string): void {
  if (!UUID.test(id)) throw new TypeError(`${what} must be a UUID`);
}

const oneOf = <T extends string>(list: readonly T[], value: string, fallback: T): T =>
  list.find((v) => v === value) ?? fallback;

const date = (value: Date | string | null): string | null =>
  value === null ? null : calendarDate(value);

// --- received files -------------------------------------------------------------------------------------------

export interface IncomingFile {
  readonly documentId: string;
  readonly outcome: IncomingOutcome;
  readonly code: string | null;
  readonly incomingId: string | null;
  readonly differences: readonly IncomingDifference[];
  readonly otherIban: string | null;
  readonly createdAt: Date;
}

interface FileRow {
  document_id: string;
  outcome: string;
  code: string | null;
  incoming_id: string | null;
  differences: string[];
  other_iban: string | null;
  created_at: Date;
}

const FILE_COLUMNS = 'document_id, outcome, code, incoming_id, differences, other_iban, created_at';

const toFile = (r: FileRow): IncomingFile => ({
  documentId: r.document_id,
  outcome: oneOf(INCOMING_OUTCOMES, r.outcome, 'pending'),
  code: r.code,
  incomingId: r.incoming_id,
  differences: r.differences.filter((d): d is IncomingDifference =>
    (INCOMING_DIFFERENCES as readonly string[]).includes(d),
  ),
  otherIban: r.other_iban,
  createdAt: r.created_at,
});

/**
 * Registers a stored document as a received file and queues its processing (app side). True when this tenant had
 * not received these bytes before; the same file again changes nothing.
 */
export async function registerIncoming(tx: Tx, documentId: string): Promise<boolean> {
  checkId(documentId, 'document id');
  const r = await tx.query<{ fresh: boolean }>('SELECT app.register_incoming($1) AS fresh', [
    documentId,
  ]);
  return r.rows[0]?.fresh === true;
}

export interface IncomingFileState extends IncomingFile {
  /** When the invoice this file belongs to arrived (or else the file itself). */
  readonly receivedAt: Date;
  /** Pending, but no job is left to process it. Uploading the file again queues a new one. */
  readonly stalled: boolean;
}

/** The file as the worker sees it: without the job state, which its role cannot read. */
export async function readIncomingFile(tx: Tx, documentId: string): Promise<IncomingFile | null> {
  if (!UUID.test(documentId)) return null;
  const r = await tx.query<FileRow>(
    `SELECT ${FILE_COLUMNS} FROM incoming_files WHERE document_id = $1`,
    [documentId],
  );
  const row = r.rows[0];
  return row ? toFile(row) : null;
}

export async function getIncomingFile(
  tx: Tx,
  documentId: string,
): Promise<IncomingFileState | null> {
  if (!UUID.test(documentId)) return null;
  const r = await tx.query<FileRow & { received_at: Date; stalled: boolean }>(
    `SELECT f.document_id, f.outcome, f.code, f.incoming_id, f.differences, f.other_iban, f.created_at,
            COALESCE(i.received_at, f.created_at) AS received_at,
            f.outcome = 'pending' AND NOT EXISTS (
              SELECT 1 FROM jobs j
               WHERE j.tenant_id = f.tenant_id AND j.type = 'receive'
                 AND j.payload ->> 'documentId' = f.document_id::text
                 AND j.status IN ('queued', 'running', 'failed')) AS stalled
       FROM incoming_files f
       LEFT JOIN incoming_invoices i ON i.tenant_id = f.tenant_id AND i.id = f.incoming_id
      WHERE f.document_id = $1`,
    [documentId],
  );
  const row = r.rows[0];
  return row ? { ...toFile(row), receivedAt: row.received_at, stalled: row.stalled } : null;
}

/** Further files that carried the same seller and number as this invoice, oldest first. */
export async function listIncomingRepeats(tx: Tx, incomingId: string): Promise<IncomingFile[]> {
  checkId(incomingId, 'incoming id');
  const r = await tx.query<FileRow>(
    `SELECT ${FILE_COLUMNS} FROM incoming_files
      WHERE incoming_id = $1 AND outcome = 'duplicate' ORDER BY created_at, document_id LIMIT 50`,
    [incomingId],
  );
  return r.rows.map(toFile);
}

/** The worker's last word on a file. False when it was settled already. */
export async function settleIncomingFile(
  tx: Tx,
  documentId: string,
  result:
    | { readonly outcome: 'recorded'; readonly incomingId: string }
    | {
        readonly outcome: 'duplicate';
        readonly incomingId: string;
        readonly differences: readonly IncomingDifference[];
        readonly otherIban: string | null;
      }
    | { readonly outcome: 'refused'; readonly code: IncomingRefusalCode },
): Promise<boolean> {
  checkId(documentId, 'document id');
  const r = await tx.query(
    `UPDATE incoming_files SET outcome = $2, code = $3, incoming_id = $4, differences = $5, other_iban = $6
      WHERE document_id = $1 AND outcome = 'pending'`,
    [
      documentId,
      result.outcome,
      result.outcome === 'refused' ? result.code : null,
      result.outcome === 'refused' ? null : result.incomingId,
      result.outcome === 'duplicate' ? [...result.differences] : [],
      result.outcome === 'duplicate' ? result.otherIban : null,
    ],
  );
  return r.rowCount === 1;
}

// --- recording (worker) ---------------------------------------------------------------------------------------

/**
 * Serializes the receipts of one tenant until the transaction ends, so that two files arriving at the same time see
 * each other (duplicates, bank history).
 */
export async function lockIncomingReceipt(tx: Tx): Promise<void> {
  await tx.query(
    `SELECT pg_advisory_xact_lock(hashtextextended('incoming:' || app.current_tenant_id()::text, 0))`,
  );
}

export interface RecordedMatch {
  readonly id: string;
  readonly receivedAt: Date;
  readonly xmlSha256: string;
  readonly ibans: string | null;
  readonly payableCents: number | null;
  readonly issueDate: string | null;
  readonly dueDate: string | null;
}

interface MatchRow {
  id: string;
  received_at: Date;
  xml_sha256: string;
  ibans: string | null;
  payable_cents: string | null;
  issue_date: Date | string | null;
  due_date: Date | string | null;
}

/** The recorded invoice with the same XML, or else the same seller VAT identifier and number. */
export async function findRecordedInvoice(
  tx: Tx,
  key: {
    readonly xmlSha256: string;
    readonly sellerVatId: string | null;
    readonly invoiceNumber: string;
  },
): Promise<RecordedMatch | null> {
  const r = await tx.query<MatchRow>(
    `SELECT id, received_at, xml_sha256, ibans, payable_cents, issue_date, due_date FROM incoming_invoices
      WHERE xml_sha256 = $1 OR ($2::text IS NOT NULL AND $3 <> '' AND seller_vat_id = $2 AND invoice_number = $3)
      ORDER BY (xml_sha256 = $1) DESC, received_at LIMIT 1`,
    [key.xmlSha256, key.sellerVatId, key.invoiceNumber],
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    receivedAt: row.received_at,
    xmlSha256: row.xml_sha256,
    ibans: row.ibans,
    payableCents: row.payable_cents === null ? null : Number(row.payable_cents),
    issueDate: date(row.issue_date),
    dueDate: date(row.due_date),
  };
}

export interface SellerHistory {
  /** Invoices of this seller received before. */
  readonly count: number;
  /** The accounts (see `NewIncoming.ibans`) of the newest of them that had any. */
  readonly lastIbans: string | null;
  /** Of the newest one that had no bank warning, or whose bank details a person confirmed. */
  readonly trustedIbans: string | null;
  /** Among them, one has this invoice number. */
  readonly sameNumber: boolean;
}

/**
 * What this tenant already received from a seller: by VAT identifier, or else by folded name (also when the VAT
 * identifier matches nothing, so that leaving it out does not hide the history).
 */
export async function sellerHistory(
  tx: Tx,
  seller: {
    readonly vatId: string | null;
    readonly nameKey: string;
    readonly invoiceNumber: string;
  },
): Promise<SellerHistory> {
  const r = await tx.query<{
    count: string;
    last_ibans: string | null;
    trusted_ibans: string | null;
    same_number: boolean | null;
  }>(
    `WITH by_vat AS (
       SELECT ibans, received_at, id, invoice_number, bank_warning, bank_confirmed
         FROM incoming_invoices WHERE $1::text IS NOT NULL AND seller_vat_id = $1),
     history AS (
       SELECT * FROM by_vat
       UNION ALL
       SELECT ibans, received_at, id, invoice_number, bank_warning, bank_confirmed
         FROM incoming_invoices
        WHERE $2 <> '' AND seller_name_key = $2 AND NOT EXISTS (SELECT 1 FROM by_vat))
     SELECT count(*) AS count,
            (SELECT ibans FROM history WHERE ibans IS NOT NULL ORDER BY received_at DESC, id LIMIT 1) AS last_ibans,
            (SELECT ibans FROM history WHERE ibans IS NOT NULL AND (NOT bank_warning OR bank_confirmed)
              ORDER BY received_at DESC, id LIMIT 1) AS trusted_ibans,
            bool_or(invoice_number = $3 AND $3 <> '') AS same_number
       FROM history`,
    [seller.vatId, seller.nameKey, seller.invoiceNumber],
  );
  const row = r.rows[0];
  return {
    count: Number(row?.count ?? 0),
    lastIbans: row?.last_ibans ?? null,
    trustedIbans: row?.trusted_ibans ?? null,
    sameNumber: row?.same_number === true,
  };
}

export interface NewIncoming {
  readonly documentId: string;
  readonly xmlSha256: string;
  readonly xmlSizeBytes: number;
  readonly xmlStorageKey: string;
  readonly content: IncomingInvoice;
  readonly warnings: readonly IncomingWarning[];
  readonly sellerNameKey: string;
  readonly sellerVatId: string | null;
  readonly skontoDate: string | null;
  readonly payableCents: number | null;
  readonly ibans: string | null;
  readonly bankWarning: boolean;
}

/** Records an invoice for the document of the held `receive` job and returns its id. */
export async function insertIncoming(tx: Tx, input: NewIncoming): Promise<string> {
  const content = IncomingInvoiceSchema.parse(input.content);
  const r = await tx.query<{ id: string }>(
    `INSERT INTO incoming_invoices (tenant_id, document_id, syntax, profile, xml_sha256, xml_size_bytes,
       xml_storage_key, content, warnings, seller_name_key, seller_vat_id, seller_name, invoice_number, issue_date,
       due_date, skonto_date, currency, payable_cents, ibans, bank_warning)
     VALUES (app.current_tenant_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17,
       $18, $19)
     RETURNING id`,
    [
      input.documentId,
      content.syntax,
      content.profile,
      input.xmlSha256,
      input.xmlSizeBytes,
      input.xmlStorageKey,
      JSON.stringify(content),
      JSON.stringify(input.warnings.map((w) => IncomingWarningSchema.parse(w))),
      input.sellerNameKey,
      input.sellerVatId,
      content.seller.name ?? '',
      content.number ?? '',
      content.issueDate,
      content.dueDate,
      input.skontoDate,
      content.currency?.slice(0, 10) ?? null,
      input.payableCents,
      input.ibans,
      input.bankWarning,
    ],
  );
  const id = r.rows[0]?.id;
  if (!id) throw new Error('insertIncoming: no id');
  return id;
}

export async function enqueueIncomingValidate(tx: Tx, incomingId: string): Promise<void> {
  checkId(incomingId, 'incoming id');
  await tx.query('SELECT app.enqueue_incoming_validate($1)', [incomingId]);
}

// --- validation -----------------------------------------------------------------------------------------------

export interface IncomingFinding {
  readonly ruleId: string;
  readonly level: 'error' | 'warning' | 'information';
  /** The validator's own words, cut short. */
  readonly technical: string;
}

export interface NewIncomingValidation {
  readonly incomingId: string;
  readonly verdict: Exclude<IncomingVerdict, 'pending'>;
  readonly scenario: string | null;
  readonly findings: readonly IncomingFinding[];
  readonly report: { readonly sha256: string; readonly storageKey: string } | null;
}

export async function insertIncomingValidation(
  tx: Tx,
  input: NewIncomingValidation,
): Promise<void> {
  await tx.query(
    `INSERT INTO incoming_validations (tenant_id, incoming_id, verdict, scenario, findings, report_sha256,
       report_storage_key)
     VALUES (app.current_tenant_id(), $1, $2, $3, $4, $5, $6)`,
    [
      input.incomingId,
      input.verdict,
      input.scenario?.slice(0, 200) ?? null,
      JSON.stringify(input.findings),
      input.report?.sha256 ?? null,
      input.report?.storageKey ?? null,
    ],
  );
}

export interface IncomingValidation {
  readonly verdict: IncomingVerdict;
  readonly scenario: string | null;
  readonly findings: readonly IncomingFinding[];
  readonly reportStorageKey: string | null;
  readonly createdAt: Date;
}

export async function latestIncomingValidation(
  tx: Tx,
  incomingId: string,
): Promise<IncomingValidation | null> {
  checkId(incomingId, 'incoming id');
  const r = await tx.query<{
    verdict: string;
    scenario: string | null;
    findings: IncomingFinding[];
    report_storage_key: string | null;
    created_at: Date;
  }>(
    `SELECT verdict, scenario, findings, report_storage_key, created_at FROM incoming_validations
      WHERE incoming_id = $1 ORDER BY id DESC LIMIT 1`,
    [incomingId],
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    verdict: oneOf(INCOMING_VERDICTS, row.verdict, 'pending'),
    scenario: row.scenario,
    findings: row.findings,
    reportStorageKey: row.report_storage_key,
    createdAt: row.created_at,
  };
}

// --- reading --------------------------------------------------------------------------------------------------

export interface IncomingRecord {
  readonly id: string;
  readonly documentId: string;
  readonly receivedAt: Date;
  readonly syntax: IncomingSyntax;
  readonly profile: string | null;
  readonly xmlSha256: string;
  readonly xmlSizeBytes: number;
  readonly xmlStorageKey: string;
  readonly content: IncomingInvoice;
  readonly warnings: readonly IncomingWarning[];
  readonly skontoDate: string | null;
  readonly payableCents: number | null;
  readonly status: IncomingStatus;
  readonly verdict: IncomingVerdict;
  readonly checkedAt: Date | null;
  readonly paidAt: Date | null;
  readonly bankConfirmedAt: Date | null;
  readonly file: {
    readonly sha256: string;
    readonly mime: string;
    readonly sizeBytes: number;
    readonly displayName: string;
    readonly storageKey: string;
    readonly activeContent: boolean;
  };
}

interface RecordRow {
  id: string;
  document_id: string;
  received_at: Date;
  syntax: string;
  profile: string | null;
  xml_sha256: string;
  xml_size_bytes: string;
  xml_storage_key: string;
  content: unknown;
  warnings: unknown;
  skonto_date: Date | string | null;
  payable_cents: string | null;
  status: string;
  verdict: string;
  checked_at: Date | null;
  paid_at: Date | null;
  bank_confirmed_at: Date | null;
  sha256: string;
  mime: string;
  size_bytes: string;
  display_name: string;
  storage_key: string;
  active_content: boolean;
}

const RECORD_SELECT = `SELECT i.id, i.document_id, i.received_at, i.syntax, i.profile, i.xml_sha256,
    i.xml_size_bytes, i.xml_storage_key, i.content, i.warnings, i.skonto_date, i.payable_cents, i.status, i.verdict,
    i.checked_at, i.paid_at, i.bank_confirmed_at, d.sha256, d.mime, d.size_bytes, d.display_name, d.storage_key,
    d.active_content
  FROM incoming_invoices i JOIN documents d ON d.tenant_id = i.tenant_id AND d.id = i.document_id`;

const toRecord = (r: RecordRow): IncomingRecord => ({
  id: r.id,
  documentId: r.document_id,
  receivedAt: r.received_at,
  syntax: r.syntax === 'ubl' ? 'ubl' : 'cii',
  profile: r.profile,
  xmlSha256: r.xml_sha256,
  xmlSizeBytes: Number(r.xml_size_bytes),
  xmlStorageKey: r.xml_storage_key,
  content: IncomingInvoiceSchema.parse(r.content),
  warnings: IncomingWarningSchema.array().parse(r.warnings),
  skontoDate: date(r.skonto_date),
  payableCents: r.payable_cents === null ? null : Number(r.payable_cents),
  status: oneOf(INCOMING_STATUSES, r.status, 'received'),
  verdict: oneOf(INCOMING_VERDICTS, r.verdict, 'pending'),
  checkedAt: r.checked_at,
  paidAt: r.paid_at,
  bankConfirmedAt: r.bank_confirmed_at,
  file: {
    sha256: r.sha256,
    mime: r.mime,
    sizeBytes: Number(r.size_bytes),
    displayName: r.display_name,
    storageKey: r.storage_key,
    activeContent: r.active_content,
  },
});

export async function getIncoming(tx: Tx, id: string): Promise<IncomingRecord | null> {
  if (!UUID.test(id)) return null;
  const r = await tx.query<RecordRow>(`${RECORD_SELECT} WHERE i.id = $1`, [id]);
  return r.rows[0] ? toRecord(r.rows[0]) : null;
}

/** The invoices of one export, oldest first (the export job). */
export async function listExportIncoming(tx: Tx, exportId: string): Promise<IncomingRecord[]> {
  checkId(exportId, 'export id');
  const r = await tx.query<RecordRow>(
    `${RECORD_SELECT}
      JOIN export_incoming e ON e.tenant_id = i.tenant_id AND e.incoming_id = i.id
     WHERE e.export_id = $1 ORDER BY i.sort_date, i.received_at, i.id`,
    [exportId],
  );
  return r.rows.map(toRecord);
}

export interface IncomingListQuery {
  readonly q?: string;
  readonly verdict?: 'valid' | 'invalid' | 'other';
  readonly from?: string;
  readonly to?: string;
  readonly after?: string;
  readonly limit?: number;
}

export interface IncomingListRow {
  readonly id: string;
  readonly sellerName: string;
  readonly invoiceNumber: string;
  readonly sortDate: string;
  readonly dueDate: string | null;
  readonly skontoDate: string | null;
  readonly currency: string | null;
  readonly payableCents: number | null;
  readonly status: IncomingStatus;
  readonly verdict: IncomingVerdict;
  /** A bank warning nobody has confirmed, or a later file with the same number and another IBAN. */
  readonly bankWarning: boolean;
}

export interface IncomingListPage {
  readonly rows: IncomingListRow[];
  readonly next: string | null;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const likeEscape = (value: string): string =>
  value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');

/** One page, newest first. Keyset: the cursor is the id of the last row, whose sort key is read back. */
export async function listIncoming(tx: Tx, query: IncomingListQuery): Promise<IncomingListPage> {
  const limit = Math.min(Math.max(query.limit ?? INCOMING_PAGE_SIZE, 1), INCOMING_PAGE_SIZE);
  const params: unknown[] = [];
  const where = ['TRUE'];
  const param = (value: unknown): string => `$${String(params.push(value))}`;

  const q = query.q?.trim() ?? '';
  if (q.length > 0 && q.length <= 100) {
    const p = param(`%${likeEscape(q)}%`);
    where.push(`(i.seller_name ILIKE ${p} ESCAPE '\\' OR i.invoice_number ILIKE ${p} ESCAPE '\\')`);
  }
  if (query.verdict === 'valid' || query.verdict === 'invalid') {
    where.push(`i.verdict = ${param(query.verdict)}`);
  } else if (query.verdict === 'other') {
    where.push(`i.verdict NOT IN ('valid', 'invalid')`);
  }
  if (query.from && ISO_DATE.test(query.from))
    where.push(`i.sort_date >= ${param(query.from)}::date`);
  if (query.to && ISO_DATE.test(query.to)) where.push(`i.sort_date <= ${param(query.to)}::date`);
  if (query.after !== undefined && UUID.test(query.after)) {
    where.push(
      `(i.sort_date, i.id) < (SELECT c.sort_date, c.id FROM incoming_invoices c WHERE c.id = ${param(query.after)})`,
    );
  }

  const r = await tx.query<{
    id: string;
    seller_name: string;
    invoice_number: string;
    sort_date: Date | string;
    due_date: Date | string | null;
    skonto_date: Date | string | null;
    currency: string | null;
    payable_cents: string | null;
    status: string;
    verdict: string;
    bank_warning: boolean;
  }>(
    `SELECT i.id, i.seller_name, i.invoice_number, i.sort_date, i.due_date, i.skonto_date, i.currency,
            i.payable_cents, i.status, i.verdict,
            (i.bank_warning AND NOT i.bank_confirmed) OR EXISTS (
              SELECT 1 FROM incoming_files f
               WHERE f.tenant_id = i.tenant_id AND f.incoming_id = i.id AND f.outcome = 'duplicate'
                 AND 'iban' = ANY (f.differences)) AS bank_warning
       FROM incoming_invoices i
      WHERE ${where.join(' AND ')}
      ORDER BY i.sort_date DESC, i.id DESC LIMIT ${param(limit + 1)}`,
    params,
  );
  const rows = r.rows.slice(0, limit).map((row): IncomingListRow => ({
    id: row.id,
    sellerName: row.seller_name,
    invoiceNumber: row.invoice_number,
    sortDate: calendarDate(row.sort_date),
    dueDate: date(row.due_date),
    skontoDate: date(row.skonto_date),
    currency: row.currency,
    payableCents: row.payable_cents === null ? null : Number(row.payable_cents),
    status: oneOf(INCOMING_STATUSES, row.status, 'received'),
    verdict: oneOf(INCOMING_VERDICTS, row.verdict, 'pending'),
    bankWarning: row.bank_warning,
  }));
  return { rows, next: r.rows.length > limit ? (rows[rows.length - 1]?.id ?? null) : null };
}

// --- acting on an invoice (app) -------------------------------------------------------------------------------

/**
 * Moves the status: received to checked, checked to paid, or paid back to checked. `bankConfirmed` records that a
 * person confirmed the bank details with the seller. False when the invoice is not in the state the move starts from
 * (or is not visible, or the user may not write).
 */
export async function setIncomingStatus(
  tx: Tx,
  id: string,
  move: 'check' | 'pay' | 'revert_payment',
  options: { readonly bankConfirmed?: boolean } = {},
): Promise<boolean> {
  checkId(id, 'incoming id');
  const [from, to] =
    move === 'check'
      ? ['received', 'checked']
      : move === 'pay'
        ? ['checked', 'paid']
        : ['paid', 'checked'];
  const r = await tx.query(
    `UPDATE incoming_invoices SET status = $3, bank_confirmed = bank_confirmed OR $4
      WHERE id = $1 AND status = $2`,
    [id, from, to, options.bankConfirmed === true],
  );
  return r.rowCount === 1;
}

/** Records that a person opened the invoice; once per person. */
export async function recordIncomingViewed(tx: Tx, id: string): Promise<boolean> {
  checkId(id, 'incoming id');
  const r = await tx.query<{ ok: boolean }>('SELECT app.audit_incoming_viewed($1) AS ok', [id]);
  return r.rows[0]?.ok === true;
}

export async function recordIncomingDownload(
  tx: Tx,
  id: string,
  kind: 'original' | 'xml' | 'report',
): Promise<boolean> {
  checkId(id, 'incoming id');
  const r = await tx.query<{ ok: boolean }>('SELECT app.audit_incoming_download($1, $2) AS ok', [
    id,
    kind,
  ]);
  return r.rows[0]?.ok === true;
}

/** Queues another validation. False when the invoice is not visible. */
export async function recheckIncoming(tx: Tx, id: string): Promise<boolean> {
  checkId(id, 'incoming id');
  const r = await tx.query<{ ok: boolean }>('SELECT app.recheck_incoming($1) AS ok', [id]);
  return r.rows[0]?.ok === true;
}
