import {
  type ConfidenceReason,
  type ExtractionResult,
  ExtractionResultSchema,
  type FieldProvenance,
} from '@durchschlag/core';

import { CONFIDENCE, confidenceOf, REVIEW_THRESHOLD } from '../rules/confidence.js';

// Merging a model's validated answer into the deterministic result (ADR-0015). The policy, in order:
//   1. a CONFIDENT rule or template value (confidence >= 0.8) wins;
//   2. the model only fills what is missing or low-confidence;
//   3. a disagreement is never resolved silently: a confident value stays and is flagged `ai_disagrees` (confidence
//      capped at 0.4); a low-confidence value that the model replaces is flagged too. The model's differing value is not
//      stored in the provenance (it holds no values); the validated answer is in `ai_calls`.
//   4. lines, allowances and charges merge as ONE unit each: the rules' list stays when every line is complete and
//      confident, otherwise the model's list replaces it as a whole. Half of one reading and half of another would be
//      a document nobody read.
// Every value taken from the model has source `ai`, its model and its prompt version, and a confidence below the
// review threshold: the review screen asks for a look at each of them whatever the number says.

const SCALARS = [
  'documentType',
  'issueDate',
  'dueDate',
  'deliveryDate',
  'buyerReference',
  'note',
] as const;
const BUYER = ['name', 'street', 'postalCode', 'city', 'country', 'vatId', 'email'] as const;
const LINE = ['name', 'quantity', 'unitCode', 'unitPrice', 'vatRate'] as const;
const LINE_REQUIRED = ['name', 'quantity', 'unitPrice', 'vatRate'] as const;
const ADJUSTMENT = ['reason', 'amount', 'vatRate'] as const;
const ADJUSTMENT_REQUIRED = ['amount'] as const;

interface Field {
  readonly value: string;
  readonly confidence: number;
}
type Item = Partial<Record<string, Field>>;

export interface AiMeta {
  readonly model: string;
  readonly promptVersion: string;
}

export interface Merged {
  readonly result: ExtractionResult;
  readonly fields: Record<string, FieldProvenance>;
  /** Values that now come from the model. 0 means the merge changed nothing but flags. */
  readonly aiFields: number;
}

const unique = <T>(list: readonly T[]): T[] => [...new Set(list)];

function ruleOrKeep(
  path: string,
  detFields: Readonly<Record<string, FieldProvenance>>,
): FieldProvenance {
  return detFields[path] ?? { source: 'rule', reasons: [] };
}

function withReason(prov: FieldProvenance, reason: ConfidenceReason): FieldProvenance {
  return { ...prov, reasons: unique([...prov.reasons, reason]).slice(0, 8) };
}

function aiProvenance(meta: AiMeta, disagrees: boolean): FieldProvenance {
  const reasons: ConfidenceReason[] = disagrees
    ? ['ai_extracted', 'ai_disagrees']
    : ['ai_extracted'];
  return { source: 'ai', reasons, model: meta.model, promptVersion: meta.promptVersion };
}

class Merge {
  readonly fields: Record<string, FieldProvenance> = {};
  aiFields = 0;

  constructor(
    private readonly detFields: Readonly<Record<string, FieldProvenance>>,
    private readonly meta: AiMeta,
  ) {}

  /** One field by path. Returns the value to put in the result, or undefined for none. */
  field(path: string, d: Field | undefined, a: Field | undefined): Field | undefined {
    if (!a) {
      if (d) this.fields[path] = ruleOrKeep(path, this.detFields);
      return d;
    }
    if (d && d.value === a.value) {
      this.fields[path] = ruleOrKeep(path, this.detFields);
      return d;
    }
    if (d && d.confidence >= REVIEW_THRESHOLD) {
      this.fields[path] = withReason(ruleOrKeep(path, this.detFields), 'ai_disagrees');
      return { value: d.value, confidence: Math.min(d.confidence, CONFIDENCE.ai_disagrees) };
    }
    const prov = aiProvenance(this.meta, d !== undefined);
    this.fields[path] = prov;
    this.aiFields++;
    return { value: a.value, confidence: confidenceOf(prov.reasons) };
  }

  /** Keeps a list of the rules as it is; flags every value when the model read something else. */
  keepList(
    prefix: string,
    list: readonly Item[],
    keys: readonly string[],
    differs: boolean,
  ): Item[] {
    return list.map((item, i) => {
      const out: Record<string, Field> = {};
      for (const key of keys) {
        const f = item[key];
        if (!f) continue;
        const path = `${prefix}[${String(i)}].${key}`;
        const prov = ruleOrKeep(path, this.detFields);
        if (differs) {
          this.fields[path] = withReason(prov, 'ai_disagrees');
          out[key] = {
            value: f.value,
            confidence: Math.min(f.confidence, CONFIDENCE.ai_disagrees),
          };
        } else {
          this.fields[path] = prov;
          out[key] = f;
        }
      }
      return out;
    });
  }

  /** Replaces a list by the model's: every value is the model's, flagged when the rules had read something else. */
  takeList(
    prefix: string,
    list: readonly Item[],
    keys: readonly string[],
    disagrees: boolean,
  ): Item[] {
    return list.map((item, i) => {
      const out: Record<string, Field> = {};
      for (const key of keys) {
        const f = item[key];
        if (!f) continue;
        const prov = aiProvenance(this.meta, disagrees);
        this.fields[`${prefix}[${String(i)}].${key}`] = prov;
        this.aiFields++;
        out[key] = { value: f.value, confidence: confidenceOf(prov.reasons) };
      }
      return out;
    });
  }
}

const complete = (list: readonly Item[], required: readonly string[]): boolean =>
  list.length > 0 &&
  list.every((item) => required.every((k) => (item[k]?.confidence ?? 0) >= REVIEW_THRESHOLD));

const sameList = (a: readonly Item[], b: readonly Item[], keys: readonly string[]): boolean =>
  a.length === b.length &&
  a.every((item, i) => keys.every((k) => item[k]?.value === b[i]?.[k]?.value));

function mergeList(
  m: Merge,
  prefix: 'lines' | 'allowances' | 'charges',
  det: readonly Item[],
  ai: readonly Item[],
  keys: readonly string[],
  required: readonly string[],
): Item[] {
  if (ai.length === 0) return m.keepList(prefix, det, keys, false);
  const same = sameList(det, ai, keys);
  if (complete(det, required)) return m.keepList(prefix, det, keys, !same);
  if (det.length > 0 && same) return m.keepList(prefix, det, keys, false);
  return m.takeList(prefix, ai, keys, det.length > 0);
}

/**
 * `det` and `detFields` are the deterministic result and its provenance; `ai` is a validated, checked answer. Returns
 * the merged result (parsed with the strict schema again) and its provenance.
 */
export function mergeAnswer(
  det: ExtractionResult,
  detFields: Readonly<Record<string, FieldProvenance>>,
  ai: ExtractionResult,
  meta: AiMeta,
): Merged {
  const m = new Merge(detFields, meta);
  const out: Record<string, unknown> = {};

  for (const key of SCALARS) {
    const f = m.field(key, det[key], ai[key]);
    if (f) out[key] = f;
  }
  const buyer: Record<string, unknown> = {};
  for (const key of BUYER) {
    const f = m.field(`buyer.${key}`, det.buyer?.[key], ai.buyer?.[key]);
    if (f) buyer[key] = f;
  }
  if (Object.keys(buyer).length > 0) out['buyer'] = buyer;

  out['lines'] = mergeList(m, 'lines', det.lines, ai.lines, LINE, LINE_REQUIRED);
  out['allowances'] = mergeList(
    m,
    'allowances',
    det.allowances,
    ai.allowances,
    ADJUSTMENT,
    ADJUSTMENT_REQUIRED,
  );
  out['charges'] = mergeList(
    m,
    'charges',
    det.charges,
    ai.charges,
    ADJUSTMENT,
    ADJUSTMENT_REQUIRED,
  );

  const parsed = ExtractionResultSchema.safeParse(out);
  // The merge builds only schema-valid parts, so this cannot fail; if it ever does, the rules' result stands.
  if (!parsed.success) return { result: det, fields: { ...detFields }, aiFields: 0 };
  return { result: parsed.data, fields: m.fields, aiFields: m.aiFields };
}
