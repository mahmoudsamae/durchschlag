import { INTAKE_MIME } from '@durchschlag/core';

import { type ReadResult, readDocx } from './docx.js';
import { type PdfReadOptions, readPdf } from './pdf.js';
import { readXlsx } from './xlsx.js';

// One entry point: the stored original (never the converted rendition) → text model. The MIME type is the one
// intake decided from the file's content (ADR-0013), never the name or the browser's Content-Type.

export type { ReadResult } from './docx.js';

export function readTextModel(
  bytes: Uint8Array,
  mime: string,
  pdf: PdfReadOptions = {},
): Promise<ReadResult> {
  if (mime === INTAKE_MIME.docx) return readDocx(bytes);
  if (mime === INTAKE_MIME.xlsx) return readXlsx(bytes);
  if (mime === INTAKE_MIME.pdf) return readPdf(bytes, pdf);
  return Promise.resolve({ ok: false, code: 'type_not_allowed' });
}
