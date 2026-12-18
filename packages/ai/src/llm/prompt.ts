import { createHash } from 'node:crypto';

import type { TextModel } from '@durchschlag/core';

import { redact } from './redact.js';

// What is sent to a model (ADR-0015). Two parts, in this order:
//   1. the fixed system prompt (a versioned file, loaded by the node entry point): the same bytes for every document,
//      so a provider can cache it;
//   2. the document, last, as redacted text between markers that say "this is data".
// Only the text model of the document goes out. Seller master data, the tenant and the file name are never part of it.

export interface PromptSpec {
  /** Name of the prompt file without extension, e.g. `extract-v1`. Part of every recording key. */
  readonly version: string;
  readonly text: string;
  /** sha256 of `text`, stored on every call: a prompt edit without a version bump is visible. */
  readonly hash: string;
}

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export const promptSpec = (version: string, text: string): PromptSpec => ({
  version,
  text,
  hash: sha256(text),
});

/** Cells of a row side by side, a block as one line, a new page marked: what a reader would see. */
export function serializeForModel(model: TextModel): string {
  const lines: string[] = [];
  let page: number | undefined;
  for (const item of model.items) {
    if (item.page !== undefined && item.page !== page) {
      page = item.page;
      if (model.format === 'pdf') lines.push(`--- page ${String(page)} ---`);
    }
    if (item.kind === 'block') lines.push(item.text);
    else
      for (const row of item.rows) {
        const cells = row.map((c) => c.text).filter((t) => t.trim() !== '');
        if (cells.length > 0) lines.push(cells.join(' | '));
      }
  }
  return lines.join('\n');
}

const OPEN = '<<<DOCUMENT';
const CLOSE = 'DOCUMENT>>>';

/** The user message: the redacted document between markers; a marker inside the text is defused. */
export function wrapDocument(text: string): string {
  const safe = text.split(OPEN).join('<<DOCUMENT').split(CLOSE).join('DOCUMENT>>');
  return `${OPEN}\n${safe}\n${CLOSE}`;
}

export interface ModelInput {
  /** What goes into the user message. */
  readonly document: string;
  /** sha256 of the redacted document text (before wrapping): the identity of the input. */
  readonly inputHash: string;
  /** Values replaced by redaction. A count only. */
  readonly redactions: number;
  /** Characters of the redacted document text. */
  readonly chars: number;
}

/** Redacts the serialized text model and wraps it. `null` when it is longer than `maxChars` (never cut silently). */
export function buildModelInput(model: TextModel, maxChars: number): ModelInput | null {
  const redacted = redact(serializeForModel(model));
  if (redacted.text.length > maxChars) return null;
  return {
    document: wrapDocument(redacted.text),
    inputHash: sha256(redacted.text),
    redactions: redacted.count,
    chars: redacted.text.length,
  };
}
