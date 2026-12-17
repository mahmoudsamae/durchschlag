import { fileURLToPath } from 'node:url';

import { EXTRACTION_ERROR_CODES, isExtractionErrorCode, TextModelSchema } from '@durchschlag/core';
import { z } from 'zod';

import { runChild } from './child.js';
import type { ReadResult } from './docx.js';

// PDF → text model, in a separate process (child.ts, pdf-child.ts; ADR-0014). The child's answer is untrusted: it is
// parsed with zod against the strict TextModel schema (limits included) before anything uses it.

export interface PdfReadOptions {
  readonly timeoutMs?: number;
  readonly maxOldSpaceMb?: number;
  readonly signal?: AbortSignal;
  /** The compiled child entry. Defaults to pdf-child.js next to this module (dist/extract/). */
  readonly script?: string;
}

export const PDF_TEXT_DEFAULTS = { timeoutMs: 20_000, maxOldSpaceMb: 256 } as const;

/** Largest answer accepted from the child: the text limit plus JSON and position overhead. */
const MAX_CHILD_OUTPUT_BYTES = 16 * 1024 * 1024;

const ChildAnswerSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), model: TextModelSchema }),
  z.strictObject({ ok: z.literal(false), code: z.enum(EXTRACTION_ERROR_CODES) }),
]);

export const defaultPdfChildScript = () =>
  fileURLToPath(new URL('./pdf-child.js', import.meta.url));

export async function readPdf(
  bytes: Uint8Array,
  options: PdfReadOptions = {},
): Promise<ReadResult> {
  const outcome = await runChild({
    script: options.script ?? defaultPdfChildScript(),
    input: bytes,
    timeoutMs: options.timeoutMs ?? PDF_TEXT_DEFAULTS.timeoutMs,
    maxOldSpaceMb: options.maxOldSpaceMb ?? PDF_TEXT_DEFAULTS.maxOldSpaceMb,
    maxOutputBytes: MAX_CHILD_OUTPUT_BYTES,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (outcome.kind === 'timeout') return { ok: false, code: 'pdf_text_timeout' };
  if (outcome.kind === 'output_too_large') return { ok: false, code: 'text_too_long' };
  if (outcome.kind !== 'exit' || outcome.code !== 0) return { ok: false, code: 'pdf_text_failed' };
  let json: unknown;
  try {
    json = JSON.parse(outcome.stdout);
  } catch {
    return { ok: false, code: 'pdf_text_failed' };
  }
  const answer = ChildAnswerSchema.safeParse(json);
  if (!answer.success) {
    // The schema refines the limits; a model over a limit is reported by its code, anything else as malformed.
    const limit = answer.error.issues.map((i) => i.message).find(isExtractionErrorCode);
    return { ok: false, code: limit ?? 'text_model_malformed' };
  }
  return answer.data.ok
    ? { ok: true, model: answer.data.model }
    : { ok: false, code: answer.data.code };
}
