import { type ExtractionResult, ExtractionResultSchema } from '@durchschlag/core';

import type { RejectionCode } from './types.js';

// A model's answer is data, never trusted (ADR-0001, ADR-0015). It is accepted only if it parses as JSON AND passes the
// strict ExtractionResultSchema of packages/core: an unknown key (an `iban`, a `seller`), a wrong type or a bad value
// rejects the WHOLE answer. There is no partial use of a rejected answer: the document goes to the next tier or to a
// person. Codes only; the schema's own messages can quote the answer.

/** More than this many lines is not an invoice this product extracts; the limit is checked before the schema. */
export const MAX_AI_LINES = 200;
export const MAX_AI_ADJUSTMENTS = 50;
/** An answer longer than this is not read at all. */
export const MAX_ANSWER_CHARS = 200_000;

export type Validated =
  | { readonly ok: true; readonly result: ExtractionResult }
  | { readonly ok: false; readonly code: RejectionCode };

export function validateAnswer(raw: string): Validated {
  if (raw.length > MAX_ANSWER_CHARS) return { ok: false, code: 'invalid_json' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: 'invalid_json' };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    return { ok: false, code: 'schema' };
  const o = parsed as Record<string, unknown>;
  const tooMany = (value: unknown, max: number) => Array.isArray(value) && value.length > max;
  if (
    tooMany(o['lines'], MAX_AI_LINES) ||
    tooMany(o['allowances'], MAX_AI_ADJUSTMENTS) ||
    tooMany(o['charges'], MAX_AI_ADJUSTMENTS)
  )
    return { ok: false, code: 'too_many_lines' };
  const result = ExtractionResultSchema.safeParse(parsed);
  return result.success ? { ok: true, result: result.data } : { ok: false, code: 'schema' };
}
