import {
  type ExtractionErrorCode,
  TEXT_MODEL_LIMITS,
  type TextCell,
  type TextModel,
} from '@durchschlag/core';
import { type OoxmlCode, parseXml, readOoxmlParts } from '@durchschlag/ooxml';

// DOCX → text model (ADR-0014). `word/document.xml` only, through the shared OOXML reader (same checks and limits as
// the upload). Paragraphs outside tables are blocks; a top-level table is a table, its cells keep their paragraphs
// joined by a space. A table inside a cell is flattened into that cell's text. Headers, footers, comments and text
// boxes are not read in this part.

export type ReadResult =
  | { readonly ok: true; readonly model: TextModel }
  | { readonly ok: false; readonly code: ExtractionErrorCode | OoxmlCode };

/** Collapses runs of white space; keeps the text within the per-item cap (cutting is not an error). */
export const clean = (text: string) =>
  text.replace(/\s+/g, ' ').trim().slice(0, TEXT_MODEL_LIMITS.maxItemChars);

export function docxToModel(xml: string): ReadResult {
  const items: TextModel['items'][number][] = [];
  let tableDepth = 0;
  let rows: TextCell[][] = [];
  let row: TextCell[] | null = null;
  let cell: string[] | null = null;
  let paragraph: string[] | null = null;
  let inText = false;
  // Counted as the model grows, so a hostile document cannot make us build more than the limits allow.
  let chars = 0;
  let blocks = 0;
  let tables = 0;
  let cells = 0;
  // Set inside the parser callbacks, which TypeScript cannot follow: declared wide on purpose.
  let overflow = null as ExtractionErrorCode | null;

  const failure = parseXml(xml, {
    open(name) {
      if (overflow) return;
      if (name === 'tbl') {
        tableDepth++;
        if (tableDepth === 1) rows = [];
      } else if (name === 'tr' && tableDepth === 1) row = [];
      else if (name === 'tc' && tableDepth === 1) cell = [];
      else if (name === 'p') paragraph ??= [];
      else if (name === 't') inText = true;
      else if (name === 'tab' && paragraph) paragraph.push(' ');
      else if ((name === 'br' || name === 'cr') && paragraph) paragraph.push(' ');
    },
    text(text) {
      if (overflow || !inText || !paragraph) return;
      chars += text.length;
      if (chars > TEXT_MODEL_LIMITS.maxChars) overflow = 'text_too_long';
      else paragraph.push(text);
    },
    close(name) {
      if (overflow) return;
      if (name === 't') inText = false;
      else if (name === 'p' && paragraph) {
        const text = paragraph.join('');
        paragraph = null;
        if (cell) cell.push(text);
        else if (clean(text)) {
          items.push({ kind: 'block', text: clean(text) });
          if (++blocks > TEXT_MODEL_LIMITS.maxBlocks) overflow = 'too_many_blocks';
        }
      } else if (name === 'tc' && tableDepth === 1 && cell && row) {
        row.push({ text: clean(cell.join(' ')) });
        cell = null;
        if (++cells > TEXT_MODEL_LIMITS.maxCells) overflow = 'too_many_cells';
      } else if (name === 'tr' && tableDepth === 1 && row) {
        if (row.some((c) => c.text)) rows.push(row);
        row = null;
      } else if (name === 'tbl') {
        tableDepth--;
        if (tableDepth === 0 && rows.length > 0) {
          items.push({ kind: 'table', rows });
          if (++tables > TEXT_MODEL_LIMITS.maxTables) overflow = 'too_many_tables';
        }
      }
    },
  });
  if (failure)
    return { ok: false, code: failure === 'ooxml_doctype' ? failure : 'text_model_malformed' };
  if (overflow) return { ok: false, code: overflow };
  return { ok: true, model: { format: 'docx', items } };
}

export async function readDocx(bytes: Uint8Array): Promise<ReadResult> {
  const read = await readOoxmlParts(bytes, (name) => name === 'word/document.xml');
  if (!read.ok) return read;
  if (read.type !== 'docx') return { ok: false, code: 'type_not_allowed' };
  const xml = read.parts.get('word/document.xml');
  if (xml === undefined) return { ok: false, code: 'ooxml_missing_part' };
  return docxToModel(xml);
}
