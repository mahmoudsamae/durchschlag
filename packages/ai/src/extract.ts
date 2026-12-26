import {
  type ExtractionErrorCode,
  type ExtractionProvenance,
  type ExtractionResult,
  ExtractionResultSchema,
  type ExtractionTier,
  type FieldProvenance,
  type TextModel,
} from '@durchschlag/core';

import { confidenceOf } from './rules/confidence.js';
import { visibleOnly } from './visible.js';
import { crossCheck } from './rules/crosscheck.js';
import {
  type AdjustmentDraft,
  BUYER_FIELDS,
  type Draft,
  emptyDraft,
  type FieldValue,
  LINE_FIELDS,
  SCALAR_FIELDS,
} from './rules/draft.js';
import { detectLocale, readBuyer, readScalars } from './rules/fields.js';
import { type Locale } from './rules/parse.js';
import { rowsOf } from './rules/rows.js';
import { findSkonto } from './rules/skonto.js';
import { fillSingleRate, findHeader, readLines } from './rules/table.js';
import { readTotals } from './rules/totals.js';
import { RULES_VERSION } from './rules/lexicon.js';
import {
  applyTemplate,
  FINGERPRINT_VERSION,
  fingerprintOf,
  type TemplateMapping,
} from './templates.js';

// Deterministic extraction, Tiers 1a and 1b (ADR-0014). No model, no network, no I/O: the same text model and
// template always give the same result. Rules run first; a template (learned from a confirmed review) then replaces
// what it can locate. The cross-check runs on the combined result. The output is parsed with core's strict
// ExtractionResultSchema before it is returned: there is no field for seller identity, IBAN, BIC or payee, and an
// invalid result is never passed on (it becomes an empty one, Tier 4).

/** Recorded with every extraction and template: rule lexicon and fingerprint version together. */
export const ENGINE_VERSION = `${RULES_VERSION}+fp${String(FINGERPRINT_VERSION)}`;

export interface DeterministicExtraction {
  readonly result: ExtractionResult;
  readonly provenance: ExtractionProvenance;
  readonly locale: Locale;
}

const EMPTY: ExtractionResult = { lines: [], allowances: [], charges: [] };

export function emptyExtraction(
  code: ExtractionErrorCode | null,
  fingerprint: string | null = null,
): DeterministicExtraction {
  return {
    result: EMPTY,
    provenance: {
      tier: 'manual',
      fields: {},
      printed: {
        lineTotal: null,
        taxExclusive: null,
        taxTotal: null,
        taxInclusive: null,
        payable: null,
      },
      fingerprint,
      code,
    },
    locale: 'de',
  };
}

export function extractDeterministic(
  full: TextModel,
  template: TemplateMapping | null = null,
): DeterministicExtraction {
  // Hidden text is never read (ADR-0015); how much there was is recorded.
  const { model, hidden } = visibleOnly(full);
  const found = extractVisible(model, template);
  return hidden === 0
    ? found
    : { ...found, provenance: { ...found.provenance, hiddenBlocks: hidden } };
}

function extractVisible(
  model: TextModel,
  template: TemplateMapping | null,
): DeterministicExtraction {
  const rows = rowsOf(model);
  const fingerprint = fingerprintOf(model);
  if (rows.length === 0) return emptyExtraction(null, fingerprint);
  const locale = detectLocale(rows);

  const draft = emptyDraft();
  readScalars(rows, draft);
  readBuyer(rows, locale, draft);
  const header = findHeader(rows);
  const table = header ? readLines(rows, header, locale, 'label_and_format') : null;
  if (table) {
    draft.lines = table.lines;
    draft.allowances.push(...table.allowances);
  }
  readTotals(rows, table?.used ?? new Set(), locale, draft);
  const fromTemplate = template ? applyTemplate(model, template, locale, draft) : 0;
  fillSingleRate(draft);
  crossCheck(draft);

  const built = build(draft);
  const parsed = ExtractionResultSchema.safeParse(built.result);
  if (!parsed.success) return emptyExtraction('text_model_malformed', fingerprint);
  const hasAny = Object.keys(built.fields).length > 0;
  const tier: ExtractionTier = !hasAny ? 'manual' : fromTemplate > 0 ? 'template' : 'rules';
  // Not part of the extraction: the AI schema derives from that contract (ADR-0021).
  const skontoHint = findSkonto(rows);
  return {
    result: parsed.data,
    provenance: {
      tier,
      fields: built.fields,
      printed: draft.printed,
      fingerprint,
      code: null,
      ...(skontoHint.length > 0 ? { skontoHint } : {}),
    },
    locale,
  };
}

function build(draft: Draft): { result: unknown; fields: Record<string, FieldProvenance> } {
  const fields: Record<string, FieldProvenance> = {};
  const out = (path: string, f: FieldValue | undefined) => {
    if (!f) return undefined;
    fields[path] = { source: f.source, reasons: [...new Set(f.reasons)] };
    return { value: f.value, confidence: confidenceOf(f.reasons) };
  };
  const result: Record<string, unknown> = {};
  // "Gutschrift": no type is proposed at all, and the reason is recorded so the review asks the human (ADR-0017).
  if (draft.selfBillingTitle) {
    delete draft.scalars.documentType;
    fields['documentType'] = { source: 'rule', reasons: ['self_billing_title'] };
  }
  for (const field of SCALAR_FIELDS) {
    const v = out(field, draft.scalars[field]);
    if (v) result[field] = v;
  }
  const buyer: Record<string, unknown> = {};
  for (const field of BUYER_FIELDS) {
    const v = out(`buyer.${field}`, draft.buyer[field]);
    if (v) buyer[field] = v;
  }
  if (Object.keys(buyer).length > 0) result['buyer'] = buyer;

  // A credit note's amounts are positive in EN 16931 (the document type carries the sign).
  const credit = draft.scalars.documentType?.value === '381';
  result['lines'] = draft.lines
    .filter((line) => line.fields.name)
    .map((line, i) => {
      const entry: Record<string, unknown> = {};
      for (const field of LINE_FIELDS) {
        const f = line.fields[field];
        if (f && credit && field === 'quantity') f.value = f.value.replace(/^-/, '');
        const v = out(`lines[${String(i)}].${field}`, f);
        if (v) entry[field] = v;
      }
      return entry;
    });
  const adjustments = (list: readonly AdjustmentDraft[], key: string) =>
    list.map((a, i) => {
      const entry: Record<string, unknown> = {};
      for (const field of ['reason', 'amount', 'vatRate'] as const) {
        const v = out(`${key}[${String(i)}].${field}`, a[field]);
        if (v) entry[field] = v;
      }
      return entry;
    });
  result['allowances'] = adjustments(draft.allowances, 'allowances');
  result['charges'] = adjustments(draft.charges, 'charges');
  return { result, fields };
}
