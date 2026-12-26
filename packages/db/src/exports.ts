import { calendarDate } from './dates.js';
import { UUID, type Tx } from './db.js';

export const EXPORT_KINDS = ['gobd', 'csv'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];
export const EXPORT_STATUSES = ['queued', 'running', 'ready', 'failed'] as const;
export type ExportStatus = (typeof EXPORT_STATUSES)[number];

export const EXPORT_MAX_INVOICES = 500;
export const EXPORT_MAX_BYTES = 200 * 1024 * 1024;

export class ExportRefusedError extends Error {
  override name = 'ExportRefusedError';
  constructor(readonly code: 'empty' | 'too_large') {
    super(`export refused: ${code}`);
  }
}

export interface ExportRecord {
  readonly id: string;
  readonly kind: ExportKind;
  readonly status: ExportStatus;
  readonly fromDate: string | null;
  readonly toDate: string | null;
  readonly invoiceCount: number;
  /** Received e-invoices in a GoBD export of a date range (ADR-0021). */
  readonly incomingCount: number;
  readonly sizeBytes: number | null;
  readonly sha256: string | null;
  readonly storageKey: string | null;
  readonly lastError: string | null;
  readonly auditHeadHash: string | null;
  readonly createdAt: Date;
}

function asDate(value: Date | string | null): string | null {
  if (value === null) return null;
  return calendarDate(value);
}

function toExport(row: {
  id: string;
  kind: string;
  status: string;
  from_date: Date | string | null;
  to_date: Date | string | null;
  invoice_count: number;
  incoming_count: number;
  size_bytes: string | null;
  sha256: string | null;
  storage_key: string | null;
  last_error: string | null;
  audit_head_hash: string | null;
  created_at: Date;
}): ExportRecord {
  return {
    id: row.id,
    kind: row.kind === 'csv' ? 'csv' : 'gobd',
    status: EXPORT_STATUSES.find((s) => s === row.status) ?? 'failed',
    fromDate: asDate(row.from_date),
    toDate: asDate(row.to_date),
    invoiceCount: row.invoice_count,
    incomingCount: row.incoming_count,
    sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
    sha256: row.sha256,
    storageKey: row.storage_key,
    lastError: row.last_error,
    auditHeadHash: row.audit_head_hash,
    createdAt: row.created_at,
  };
}

const COLUMNS = `id, kind, status, from_date, to_date, invoice_count, incoming_count,
                 size_bytes, sha256, storage_key, last_error, audit_head_hash, created_at`;

export async function requestExport(
  tx: Tx,
  input: {
    readonly kind: ExportKind;
    readonly from?: string;
    readonly to?: string;
    readonly ids?: readonly string[];
  },
): Promise<string> {
  try {
    const r = await tx.query<{ id: string }>(
      'SELECT app.request_export($1, $2::date, $3::date, $4::uuid[]) AS id',
      [input.kind, input.from ?? null, input.to ?? null, input.ids ?? null],
    );
    const id = r.rows[0]?.id;
    if (!id) throw new Error('requestExport: no id');
    return id;
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.includes('export_refused:empty')) throw new ExportRefusedError('empty');
    if (message.includes('export_refused:too_large')) throw new ExportRefusedError('too_large');
    throw error;
  }
}

export async function listExports(tx: Tx, limit = 10): Promise<ExportRecord[]> {
  const cap = Math.min(Math.max(limit, 1), 50);
  const r = await tx.query<Parameters<typeof toExport>[0]>(
    `SELECT ${COLUMNS} FROM exports ORDER BY created_at DESC, id DESC LIMIT $1`,
    [cap],
  );
  return r.rows.map(toExport);
}

export async function getExport(tx: Tx, id: string): Promise<ExportRecord | null> {
  if (!UUID.test(id)) throw new TypeError('export id must be a UUID');
  const r = await tx.query<Parameters<typeof toExport>[0]>(
    `SELECT ${COLUMNS} FROM exports WHERE id = $1`,
    [id],
  );
  const row = r.rows[0];
  return row ? toExport(row) : null;
}

export async function listExportInvoiceIds(tx: Tx, exportId: string): Promise<string[]> {
  if (!UUID.test(exportId)) throw new TypeError('export id must be a UUID');
  const r = await tx.query<{ invoice_id: string }>(
    `SELECT invoice_id FROM export_invoices WHERE export_id = $1 ORDER BY invoice_id`,
    [exportId],
  );
  return r.rows.map((row) => row.invoice_id);
}

export async function markExportRunning(tx: Tx, id: string): Promise<void> {
  await tx.query(`UPDATE exports SET status = 'running', last_error = NULL WHERE id = $1`, [id]);
}

export async function markExportReady(
  tx: Tx,
  id: string,
  input: {
    readonly sizeBytes: number;
    readonly sha256: string;
    readonly storageKey: string;
    readonly auditHeadHash: string;
    readonly invoiceCount: number;
  },
): Promise<void> {
  await tx.query(
    `UPDATE exports SET status = 'ready', size_bytes = $2, sha256 = $3, storage_key = $4,
            audit_head_hash = $5, invoice_count = $6, last_error = NULL
      WHERE id = $1`,
    [id, input.sizeBytes, input.sha256, input.storageKey, input.auditHeadHash, input.invoiceCount],
  );
}

export async function markExportFailed(tx: Tx, id: string, code: string): Promise<void> {
  await tx.query(`UPDATE exports SET status = 'failed', last_error = $2 WHERE id = $1`, [id, code]);
}

export async function recordExportDownload(tx: Tx, id: string): Promise<boolean> {
  if (!UUID.test(id)) throw new TypeError('export id must be a UUID');
  const r = await tx.query<{ ok: boolean }>('SELECT app.audit_export_download($1) AS ok', [id]);
  return r.rows[0]?.ok === true;
}

export async function recordExportFailure(tx: Tx, id: string, code: string): Promise<boolean> {
  const r = await tx.query<{ ok: boolean }>('SELECT app.audit_export_failed($1, $2) AS ok', [
    id,
    code,
  ]);
  return r.rows[0]?.ok === true;
}

export async function storageKeyReferenced(tx: Tx, key: string): Promise<boolean> {
  const r = await tx.query<{ ok: boolean }>('SELECT app.storage_key_referenced($1) AS ok', [key]);
  return r.rows[0]?.ok === true;
}
