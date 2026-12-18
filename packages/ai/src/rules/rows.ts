import type { TextModel } from '@durchschlag/core';

// The text model flattened into rows (ADR-0014). Every extractor works on rows, whatever the format: a paragraph or
// PDF line is a row with one cell, a table row is a row with its cells. `col` is the column a cell belongs to: the
// cell index in DOCX and PDF, the column letter in XLSX (empty cells are absent there, so the index would lie).

export interface Cell {
  readonly text: string;
  readonly col: number;
  readonly numeric: boolean;
  readonly x: number | undefined;
  readonly page: number | undefined;
}

export interface Row {
  readonly index: number;
  readonly cells: readonly Cell[];
  /** Index of the table in the model, or null for a block. */
  readonly table: number | null;
}

function columnOf(address: string | undefined, fallback: number): number {
  const letters = address?.match(/^[A-Z]+/)?.[0];
  if (!letters) return fallback;
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function rowsOf(model: TextModel): Row[] {
  const rows: Row[] = [];
  model.items.forEach((item, itemIndex) => {
    if (item.kind === 'block') {
      // Hidden text is never read (ADR-0015): not by the rules, not for a fingerprint, not to learn a template.
      if (item.hidden) return;
      rows.push({
        index: rows.length,
        table: null,
        cells: [{ text: item.text, col: 0, numeric: false, x: item.x, page: item.page }],
      });
      return;
    }
    for (const row of item.rows) {
      const cells = row
        .map((cell, i) => ({
          // A hidden cell is blanked, not removed, so the columns after it keep their index.
          text: cell.hidden ? '' : cell.text,
          col: columnOf(cell.address, i),
          numeric: cell.numeric === true,
          x: cell.x,
          page: cell.page ?? item.page,
        }))
        .filter((c) => c.text.trim() !== '');
      if (cells.length > 0) rows.push({ index: rows.length, table: itemIndex, cells });
    }
  });
  return rows;
}

/**
 * A label as compared against the lexicon and stored in templates: lower case, ß as ss, dots removed, white space
 * collapsed, trailing colons and spaces cut. Never contains a value (the caller checks for digits).
 */
export function normLabel(text: string): string {
  return text
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/\./g, '')
    .replace(/[([]\s*(€|eur|euro)\s*[)\]]|\bin (€|eur)\b|€/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[\s:]+$/, '')
    .trim();
}

/** Splits "Label: value" into its parts; null when the cell has no colon or the part before it is not a label. */
export function splitLabel(text: string): { label: string; rest: string } | null {
  const i = text.indexOf(':');
  if (i <= 0) return null;
  const label = text.slice(0, i);
  if (/\d/.test(label) || label.length > 60) return null;
  return { label, rest: text.slice(i + 1).trim() };
}

export const hasDigit = (text: string) => /\d/.test(text);
