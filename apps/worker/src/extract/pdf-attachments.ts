import { fileURLToPath } from 'node:url';

import { INCOMING_MAX_XML_BYTES, INCOMING_REFUSAL_CODES } from '@durchschlag/core';
import { z } from 'zod';

import { runChild } from './child.js';

// The embedded invoice XML of a ZUGFeRD / Factur-X PDF, read in a separate process (pdf-attachments-child.ts). The
// child's answer is untrusted and parsed with zod before anything uses it.

export interface AttachmentOptions {
  readonly timeoutMs?: number;
  readonly maxOldSpaceMb?: number;
  readonly signal?: AbortSignal;
  readonly script?: string;
}

/** Base64 of the largest XML, plus the JSON around it. */
const MAX_CHILD_OUTPUT_BYTES = Math.ceil(INCOMING_MAX_XML_BYTES / 3) * 4 + 1024;

const AnswerSchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    name: z.string().max(100),
    xml: z.base64(),
    otherXml: z.number().int().min(0),
  }),
  z.strictObject({ ok: z.literal(false), code: z.enum(INCOMING_REFUSAL_CODES) }),
]);

export type AttachmentResult =
  | {
      readonly ok: true;
      readonly name: string;
      readonly xml: Uint8Array;
      /** Further XML files in the PDF, which are not used. */
      readonly otherXml: number;
    }
  | { readonly ok: false; readonly code: (typeof INCOMING_REFUSAL_CODES)[number] };

export async function readPdfInvoiceXml(
  pdf: Uint8Array,
  options: AttachmentOptions = {},
): Promise<AttachmentResult> {
  const outcome = await runChild({
    script: options.script ?? fileURLToPath(new URL('./pdf-attachments-child.js', import.meta.url)),
    input: pdf,
    timeoutMs: options.timeoutMs ?? 20_000,
    maxOldSpaceMb: options.maxOldSpaceMb ?? 256,
    maxOutputBytes: MAX_CHILD_OUTPUT_BYTES,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (outcome.kind === 'output_too_large') return { ok: false, code: 'attachment_too_large' };
  if (outcome.kind !== 'exit' || outcome.code !== 0) return { ok: false, code: 'pdf_unreadable' };
  let json: unknown;
  try {
    json = JSON.parse(outcome.stdout);
  } catch {
    return { ok: false, code: 'pdf_unreadable' };
  }
  const answer = AnswerSchema.safeParse(json);
  if (!answer.success) return { ok: false, code: 'pdf_unreadable' };
  if (!answer.data.ok) return answer.data;
  return {
    ok: true,
    name: answer.data.name,
    xml: new Uint8Array(Buffer.from(answer.data.xml, 'base64')),
    otherXml: answer.data.otherXml,
  };
}
