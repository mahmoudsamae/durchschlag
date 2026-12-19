import type { TextModel } from '@durchschlag/core';

import { candidates, cellLabel } from './rules/fields.js';
import { rowsOf } from './rules/rows.js';
import { visibleOnly } from './visible.js';

// The number printed on the uploaded document. Duplicate detection only: it never becomes BT-1 and never enters XML
// (ADR-0005, ADR-0018). Hidden text is ignored, like every other extraction tier.

const LABEL =
  /^(rechnungsnummer|rechnungs-nr|rechnungsnr|rechnung nr|rechnung-nr|invoice number|invoice no|invoice nr|invoice #)$/;

const VALUE = /^[A-Za-z0-9][A-Za-z0-9/_.:-]{0,99}$/;

/** The first invoice number printed next to a known label, or null. */
export function printedNumberOf(full: TextModel): string | null {
  const { model } = visibleOnly(full);
  const rows = rowsOf(model);
  for (const row of rows) {
    for (const [index, cell] of row.cells.entries()) {
      const parts = cellLabel(cell);
      if (!parts?.label || !LABEL.test(parts.label)) continue;
      for (const found of candidates(rows, row, index, parts.rest)) {
        const value = found.text.trim();
        if (VALUE.test(value)) return value;
      }
    }
  }
  return null;
}
