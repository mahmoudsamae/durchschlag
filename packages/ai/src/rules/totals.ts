import { addCents, type Cents, formatCents, parseCents } from '@durchschlag/core';

import { type Draft, ruleValue } from './draft.js';
import { ALLOWANCE_LABEL, CHARGE_LABEL, TAX_LABEL, TOTAL_LABELS } from './lexicon.js';
import { type Locale, parseAmount, parseVatRateText } from './parse.js';
import { normLabel, type Row, splitLabel } from './rows.js';

// Printed totals, VAT rows and document level allowances and charges (ADR-0014). The printed totals are never the
// truth: they feed the cross-check and the review screen's comparison. Sums of several VAT rows use core money.

/** The label part of a cell: before a colon, or the text without a trailing amount ("Gesamtbetrag 96,30 €"). */
export function labelPart(text: string): string {
  const split = splitLabel(text);
  if (split) return split.label;
  const colon = text.indexOf(':');
  if (colon > 0) return text.slice(0, colon);
  return text.replace(/\s*[-+(]?[\d.,]+\)?-?\s*(€|eur)?\s*$/i, '');
}

type TotalKind = keyof typeof TOTAL_LABELS | 'tax' | 'allowance' | 'charge';

export function totalKindOf(text: string): TotalKind | null {
  const label = normLabel(labelPart(text));
  if (!label) return null;
  for (const [kind, pattern] of Object.entries(TOTAL_LABELS)) {
    if (pattern.test(label)) return kind as keyof typeof TOTAL_LABELS;
  }
  if (TAX_LABEL.test(label)) return 'tax';
  if (ALLOWANCE_LABEL.test(label)) return 'allowance';
  if (CHARGE_LABEL.test(label)) return 'charge';
  return null;
}

/** A row that ends the line table: its first cell is a totals, VAT or adjustment label. */
export function isStopRow(row: Row): boolean {
  const first = row.cells[0];
  return first !== undefined && totalKindOf(first.text) !== null;
}

/** The last amount in the row after the label cell (same cell after the label, or a later cell). */
function amountAfter(row: Row, index: number, locale: Locale): string | null {
  const cell = row.cells[index];
  if (!cell) return null;
  const candidates = [
    cell.text.slice(labelPart(cell.text).length).replace(/^\s*:/, ''),
    ...row.cells.slice(index + 1).map((c) => c.text),
  ];
  let found: string | null = null;
  for (const [i, text] of candidates.entries()) {
    const numeric = i > 0 && row.cells[index + i]?.numeric === true;
    const parsed = text.trim() ? parseAmount(text.trim(), locale, numeric) : null;
    if (parsed) found = parsed.value;
  }
  return found;
}

/** Reads totals, VAT rows and adjustments from every row not used as a line. */
export function readTotals(
  rows: readonly Row[],
  used: ReadonlySet<number>,
  locale: Locale,
  draft: Draft,
): void {
  let tax: Cents | null = null;
  for (const row of rows) {
    if (used.has(row.index)) continue;
    for (const [index, cell] of row.cells.entries()) {
      const kind = totalKindOf(cell.text);
      if (!kind) continue;
      const amount = amountAfter(row, index, locale);
      if (amount === null) break;
      const label = labelPart(cell.text).trim();
      if (kind === 'tax') {
        const rate = /(\d+(?:[,.]\d+)?)\s?%/.exec(label);
        const parsedRate = rate ? parseVatRateText(rate[1] ?? '', locale) : null;
        if (parsedRate) draft.rates.add(parsedRate.value);
        const cents = parseCents(amount);
        if (cents.ok) tax = tax === null ? cents.value : addCents(tax, cents.value);
      } else if (kind === 'allowance' || kind === 'charge') {
        const absolute = amount.replace(/^-/, '');
        (kind === 'allowance' ? draft.allowances : draft.charges).push({
          reason: ruleValue(label),
          amount: ruleValue(absolute),
        });
      } else {
        draft.printed[kind] ??= amount;
      }
      break;
    }
  }
  if (tax !== null) draft.printed.taxTotal = formatCents(tax);
}
