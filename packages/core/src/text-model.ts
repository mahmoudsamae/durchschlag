import { z } from 'zod';

import { parseCents } from './money.js';
import { SkontoSchema } from './skonto-schema.js';

// Document text model and extraction provenance (ADR-0014). One normalized shape for DOCX, XLSX and text PDFs, so
// that every extraction tier reads the same thing: ordered items, each a block (a paragraph or a line) or a table
// (rows of cells). Position is kept where the format has it: page and x/y in PDF points (y from the top), the cell
// address in XLSX. The readers live in the worker; this file is the contract between them and the extractors.
// Codes are stable: add, never rename.

export const TEXT_MODEL_LIMITS = {
  /** Characters over all blocks and cells. */
  maxChars: 200_000,
  /** Blocks (paragraphs, lines). */
  maxBlocks: 5_000,
  /** Tables. An XLSX sheet is one table. */
  maxTables: 50,
  /** Cells over all tables. */
  maxCells: 20_000,
  /** Characters of one block or cell; longer text is cut, which is not an error. */
  maxItemChars: 2_000,
} as const;

/** Why a document produced no (or a partial) text model. The invoice still goes to review (Tier 4). */
export const EXTRACTION_ERROR_CODES = [
  'no_text_layer',
  'text_too_long',
  'too_many_blocks',
  'too_many_tables',
  'too_many_cells',
  'text_model_malformed',
  'pdf_text_timeout',
  'pdf_text_failed',
  // Model tiers (ADR-0015). Stored next to the extraction when the AI could not or did not help.
  'ai_unavailable',
  'ai_budget_exhausted',
  'ai_rejected',
  'ai_input_too_large',
] as const;
export type ExtractionErrorCode = (typeof EXTRACTION_ERROR_CODES)[number];

export const isExtractionErrorCode = (value: unknown): value is ExtractionErrorCode =>
  typeof value === 'string' && (EXTRACTION_ERROR_CODES as readonly string[]).includes(value);

const Coordinate = z.number().min(0).max(100_000);
const Text = z.string().max(TEXT_MODEL_LIMITS.maxItemChars);

/** Position where the format has one. */
const PositionShape = {
  /** 1-based page (PDF) or sheet (XLSX). */
  page: z.number().int().min(1).max(1000).optional(),
  x: Coordinate.optional(),
  y: Coordinate.optional(),
  /** XLSX cell address, e.g. "B7". */
  address: z
    .string()
    .regex(/^[A-Z]{1,3}[1-9][0-9]{0,6}$/)
    .optional(),
};

export const TextCellSchema = z.strictObject({
  text: Text,
  ...PositionShape,
  /**
   * The text is a number in canonical form (`-1234.5`, dot, no grouping): an XLSX number cell. Locale rules do not
   * apply to it. A date cell is given as `YYYY-MM-DD` text instead.
   */
  numeric: z.literal(true).optional(),
  /** Hidden from a human reader (ADR-0015): never read by a tier. */
  hidden: z.literal(true).optional(),
});

export const TextBlockSchema = z.strictObject({
  kind: z.literal('block'),
  text: Text,
  ...PositionShape,
  /** Hidden from a human reader: DOCX vanish, white or near-white text, under 4 pt, PDF invisible or off the page. */
  hidden: z.literal(true).optional(),
});

export const TextTableSchema = z.strictObject({
  kind: z.literal('table'),
  page: PositionShape.page,
  rows: z.array(z.array(TextCellSchema).max(200)).max(TEXT_MODEL_LIMITS.maxCells),
});

export const TextModelSchema = z
  .strictObject({
    format: z.enum(['docx', 'xlsx', 'pdf']),
    pages: z.number().int().min(0).max(1000).optional(),
    items: z
      .array(z.discriminatedUnion('kind', [TextBlockSchema, TextTableSchema]))
      .max(TEXT_MODEL_LIMITS.maxBlocks + TEXT_MODEL_LIMITS.maxTables),
  })
  .superRefine((model, ctx) => {
    const code = textModelLimitCode(model);
    if (code) ctx.addIssue({ code: 'custom', message: code });
  });

export type TextCell = z.infer<typeof TextCellSchema>;
export type TextBlock = z.infer<typeof TextBlockSchema>;
export type TextTable = z.infer<typeof TextTableSchema>;
export type TextModel = z.infer<typeof TextModelSchema>;

/** The first limit a model exceeds, or null. Readers call it while building; the schema checks it again. */
export function textModelLimitCode(model: {
  readonly items: ReadonlyArray<
    | { readonly kind: 'block'; readonly text: string }
    | {
        readonly kind: 'table';
        readonly rows: ReadonlyArray<ReadonlyArray<{ readonly text: string }>>;
      }
  >;
}): ExtractionErrorCode | null {
  let blocks = 0;
  let tables = 0;
  let cells = 0;
  let chars = 0;
  for (const item of model.items) {
    if (item.kind === 'block') {
      blocks++;
      chars += item.text.length;
    } else {
      tables++;
      for (const row of item.rows) {
        cells += row.length;
        for (const cell of row) chars += cell.text.length;
      }
    }
  }
  if (blocks > TEXT_MODEL_LIMITS.maxBlocks) return 'too_many_blocks';
  if (tables > TEXT_MODEL_LIMITS.maxTables) return 'too_many_tables';
  if (cells > TEXT_MODEL_LIMITS.maxCells) return 'too_many_cells';
  if (chars > TEXT_MODEL_LIMITS.maxChars) return 'text_too_long';
  return null;
}

// --- Provenance -------------------------------------------------------------------------------------------------

/** Which tier produced an extraction (ADR-0004, ADR-0014). `manual`: nothing could be extracted (Tier 4). */
export const EXTRACTION_TIERS = [
  'cache',
  'template',
  'rules',
  'manual',
  'ai_small',
  'ai_large',
] as const;
export type ExtractionTier = (typeof EXTRACTION_TIERS)[number];

/** Where one field's value came from. */
export const FIELD_SOURCES = ['template', 'rule', 'ai'] as const;
export type FieldSource = (typeof FIELD_SOURCES)[number];

/** Why a confidence is what it is. Shown to nobody verbatim; the review screen maps them to text. */
export const CONFIDENCE_REASONS = [
  'label_and_format',
  'label_ambiguous',
  'position_only',
  'locale_guessed',
  'date_ambiguous',
  'totals_mismatch',
  'template_locator',
  'ai_extracted',
  'ai_disagrees',
  /** The document is titled "Gutschrift": in German VAT law that is self-billing, not a correction (ADR-0017). */
  'self_billing_title',
] as const;
export type ConfidenceReason = (typeof CONFIDENCE_REASONS)[number];

/** A path into the review form, e.g. `issueDate`, `buyer.city`, `lines[2].unitPrice`. */
const FieldPathSchema = z.string().regex(/^[a-zA-Z]+(\[\d{1,4}\])?(\.[a-zA-Z]+)?$/);

const AmountString = z.string().refine((s) => parseCents(s).ok, { error: 'invalid amount' });

/** Totals as printed on the document, for the cross-check and the review screen. Never used as the truth. */
export const PrintedTotalsSchema = z.strictObject({
  lineTotal: AmountString.nullable(),
  taxExclusive: AmountString.nullable(),
  taxTotal: AmountString.nullable(),
  taxInclusive: AmountString.nullable(),
  payable: AmountString.nullable(),
});
export type PrintedTotals = z.infer<typeof PrintedTotalsSchema>;

export const FieldProvenanceSchema = z.strictObject({
  source: z.enum(FIELD_SOURCES),
  reasons: z.array(z.enum(CONFIDENCE_REASONS)).max(8),
  /** Set when `source` is `ai`: which model and which prompt version produced the value (ADR-0015). */
  model: z.string().min(1).max(100).optional(),
  promptVersion: z.string().min(1).max(50).optional(),
});
export type FieldProvenance = z.infer<typeof FieldProvenanceSchema>;

/** Everything about an extraction that is not a value: kept next to `ExtractionResult`, never inside it. */
export const ExtractionProvenanceSchema = z.strictObject({
  tier: z.enum(EXTRACTION_TIERS),
  fields: z.record(FieldPathSchema, FieldProvenanceSchema),
  printed: PrintedTotalsSchema,
  /** Structural hash of the layout (sha256 hex), when the text model was not empty. */
  fingerprint: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  code: z.enum(EXTRACTION_ERROR_CODES).nullable(),
  /** Blocks and cells that a human reader cannot see; removed before any tier read the text (ADR-0015). */
  hiddenBlocks: z.number().int().min(0).max(100_000).optional(),
  /** Skonto wording found on the document: a suggestion for the person, never applied (ADR-0021). */
  skontoHint: SkontoSchema.optional(),
});
export type ExtractionProvenance = z.infer<typeof ExtractionProvenanceSchema>;

export const EMPTY_PRINTED_TOTALS: PrintedTotals = {
  lineTotal: null,
  taxExclusive: null,
  taxTotal: null,
  taxInclusive: null,
  payable: null,
};
