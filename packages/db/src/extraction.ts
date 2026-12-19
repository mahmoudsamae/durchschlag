import {
  type ExtractionProvenance,
  ExtractionProvenanceSchema,
  type ExtractionResult,
  ExtractionResultSchema,
  EXTRACTION_TIERS,
  type ExtractionTier,
  type TextModel,
  TextModelSchema,
} from '@durchschlag/core';

import { type Tx, UUID } from './db.js';

// Extractions and templates (ADR-0014, migration 0006).
//  - worker side, inside `withJob` of an `extract` job: `latestExtraction` (Tier 0), `findTemplate` (Tier 1b),
//    `insertExtraction`, `setInvoiceExtraction`; inside a `convert` job: `enqueueExtract`.
//  - app side, inside `withTenant`: `latestExtraction` (review screen) and `saveTemplate` (review confirmed).
// Every jsonb value is validated with the core schema on the way in AND on the way out: a row is never trusted
// just because it is in the database.

function checkId(id: string, what: string): void {
  if (!UUID.test(id)) throw new TypeError(`${what} must be a UUID`);
}

const FINGERPRINT = /^[0-9a-f]{64}$/;

export interface ExtractionRecord {
  readonly id: string;
  readonly documentId: string;
  readonly tier: ExtractionTier;
  readonly result: ExtractionResult;
  readonly provenance: ExtractionProvenance;
  readonly textModel: TextModel | null;
  readonly engineVersion: string;
  readonly templateId: string | null;
  readonly durationMs: number;
  readonly timings: Readonly<Record<string, number>>;
  readonly createdAt: Date;
}

export interface NewExtraction {
  readonly documentId: string;
  readonly tier: ExtractionTier;
  readonly result: ExtractionResult;
  readonly provenance: ExtractionProvenance;
  readonly textModel: TextModel | null;
  readonly engineVersion: string;
  readonly templateId: string | null;
  readonly durationMs: number;
  readonly timings: Readonly<Record<string, number>>;
}

function toTier(value: string): ExtractionTier {
  const tier = EXTRACTION_TIERS.find((t) => t === value);
  if (!tier) throw new Error('extraction tier unknown to packages/core');
  return tier;
}

function cleanTimings(timings: Readonly<Record<string, number>>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(timings)) {
    if (/^[a-z][a-zA-Z0-9]{0,30}$/.test(key) && Number.isFinite(value) && value >= 0) {
      out[key] = Math.round(value);
    }
  }
  return out;
}

/** Appends an extraction (the table is append-only). */
export async function insertExtraction(tx: Tx, input: NewExtraction): Promise<string> {
  checkId(input.documentId, 'document id');
  if (input.templateId !== null) checkId(input.templateId, 'template id');
  const result = ExtractionResultSchema.parse(input.result);
  const provenance = ExtractionProvenanceSchema.parse(input.provenance);
  const textModel = input.textModel === null ? null : TextModelSchema.parse(input.textModel);
  const r = await tx.query<{ id: string }>(
    `INSERT INTO extractions (tenant_id, document_id, tier, result, provenance, text_model, engine_version,
                              template_id, duration_ms, timings)
     VALUES (app.current_tenant_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id`,
    [
      input.documentId,
      input.tier,
      result,
      provenance,
      textModel,
      input.engineVersion,
      input.templateId,
      Math.max(0, Math.round(input.durationMs)),
      cleanTimings(input.timings),
    ],
  );
  const row = r.rows[0];
  if (!row) throw new Error('insertExtraction: no row returned');
  return row.id;
}

/** The newest extraction of a document, or null. `withTextModel: false` skips the (large) text model. */
export async function latestExtraction(
  tx: Tx,
  documentId: string,
  options: { readonly withTextModel?: boolean } = {},
): Promise<ExtractionRecord | null> {
  checkId(documentId, 'document id');
  const r = await tx.query<{
    id: string;
    document_id: string;
    tier: string;
    result: unknown;
    provenance: unknown;
    text_model: unknown;
    engine_version: string;
    template_id: string | null;
    duration_ms: number;
    timings: Record<string, number>;
    created_at: Date;
  }>(
    `SELECT id, document_id, tier, result, provenance,
            ${options.withTextModel === false ? 'NULL::jsonb AS text_model' : 'text_model'},
            engine_version, template_id, duration_ms, timings, created_at
       FROM extractions WHERE document_id = $1
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [documentId],
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    documentId: row.document_id,
    tier: toTier(row.tier),
    result: ExtractionResultSchema.parse(row.result),
    provenance: ExtractionProvenanceSchema.parse(row.provenance),
    textModel: row.text_model === null ? null : TextModelSchema.parse(row.text_model),
    engineVersion: row.engine_version,
    templateId: row.template_id,
    durationMs: row.duration_ms,
    timings: row.timings,
    createdAt: row.created_at,
  };
}

export interface TemplateRecord {
  readonly id: string;
  readonly fingerprint: string;
  /** Unvalidated here: packages/ai owns the mapping schema and validates it before use. */
  readonly mapping: unknown;
  readonly engineVersion: string;
  readonly updatedAt?: Date;
}

export async function findTemplate(tx: Tx, fingerprint: string): Promise<TemplateRecord | null> {
  if (!FINGERPRINT.test(fingerprint)) throw new TypeError('fingerprint must be sha256 hex');
  const r = await tx.query<{
    id: string;
    fingerprint: string;
    mapping: unknown;
    engine_version: string;
  }>('SELECT id, fingerprint, mapping, engine_version FROM templates WHERE fingerprint = $1', [
    fingerprint,
  ]);
  const row = r.rows[0];
  return row
    ? {
        id: row.id,
        fingerprint: row.fingerprint,
        mapping: row.mapping,
        engineVersion: row.engine_version,
      }
    : null;
}

/**
 * Saves the template of a layout for the current tenant; a second confirmation of the same layout replaces the
 * mapping. Idempotent. The caller validates `mapping` (packages/ai TemplateMappingSchema) before calling.
 */
export async function listTemplates(tx: Tx): Promise<TemplateRecord[]> {
  const r = await tx.query<{
    id: string;
    fingerprint: string;
    mapping: unknown;
    engine_version: string;
    updated_at: Date;
  }>(
    `SELECT id, fingerprint, mapping, engine_version, updated_at
       FROM templates ORDER BY updated_at DESC, id`,
  );
  return r.rows.map((row) => ({
    id: row.id,
    fingerprint: row.fingerprint,
    mapping: row.mapping,
    engineVersion: row.engine_version,
    updatedAt: row.updated_at,
  }));
}

export async function deleteTemplate(tx: Tx, id: string): Promise<boolean> {
  checkId(id, 'template id');
  const r = await tx.query('DELETE FROM templates WHERE id = $1', [id]);
  return r.rowCount === 1;
}

export async function setInvoicePrintedNumber(
  tx: Tx,
  invoiceId: string,
  printedNumber: string | null,
): Promise<void> {
  checkId(invoiceId, 'invoice id');
  await tx.query('UPDATE invoices SET printed_number = $2 WHERE id = $1', [
    invoiceId,
    printedNumber,
  ]);
}

export async function saveTemplate(
  tx: Tx,
  input: { readonly fingerprint: string; readonly mapping: object; readonly engineVersion: string },
): Promise<{ id: string; created: boolean }> {
  if (!FINGERPRINT.test(input.fingerprint)) throw new TypeError('fingerprint must be sha256 hex');
  const r = await tx.query<{ id: string; created: boolean }>(
    `INSERT INTO templates (tenant_id, fingerprint, mapping, engine_version)
     VALUES (app.current_tenant_id(), $1, $2, $3)
     ON CONFLICT (tenant_id, fingerprint)
       DO UPDATE SET mapping = EXCLUDED.mapping, engine_version = EXCLUDED.engine_version
     RETURNING id, (xmax = 0) AS created`,
    [input.fingerprint, input.mapping, input.engineVersion],
  );
  const row = r.rows[0];
  if (!row) throw new Error('saveTemplate: no row returned');
  return { id: row.id, created: row.created };
}

/** Stores the extraction on the job's invoice (worker: only the invoice of the job's document is visible). */
export async function setInvoiceExtraction(
  tx: Tx,
  invoiceId: string,
  extraction: ExtractionResult,
): Promise<boolean> {
  checkId(invoiceId, 'invoice id');
  const r = await tx.query('UPDATE invoices SET extraction = $2 WHERE id = $1', [
    invoiceId,
    ExtractionResultSchema.parse(extraction),
  ]);
  return r.rowCount === 1;
}

/** Enqueues the extract job of the document of the convert job held in this transaction. Idempotent. */
export async function enqueueExtract(tx: Tx): Promise<string> {
  const r = await tx.query<{ id: string }>('SELECT app.enqueue_extract() AS id');
  const id = r.rows[0]?.id;
  if (!id) throw new Error('enqueueExtract: no job id');
  return id;
}
