import type { ConfidenceReason } from '@durchschlag/core';

import {
  type AdjustmentDraft,
  type Draft,
  type FieldValue,
  type LineDraft,
  ruleValue,
} from './draft.js';
import { ALLOWANCE_LABEL, type Column, HEADER_LABELS, NOT_A_LINE } from './lexicon.js';
import {
  type Locale,
  type Parsed,
  parseAmount,
  parseQuantityText,
  parseUnitPriceText,
  parseVatRateText,
  splitQuantityUnit,
  unitCode,
} from './parse.js';
import { type Cell, normLabel, type Row } from './rows.js';
import { isStopRow } from './totals.js';

// The line item table (ADR-0014). A header row names the columns; every following row with a description and a
// quantity or unit price is a line, until a totals or adjustment row. A repeated header (the table continues on the
// next page) is skipped, carry-over rows ("Übertrag") too.

export interface HeaderColumn {
  readonly column: Column;
  readonly col: number;
  readonly x: number | undefined;
  /** Normalized header text: part of the fingerprint and of a template, never a value. */
  readonly label: string;
}

export interface Header {
  readonly row: number;
  readonly columns: readonly HeaderColumn[];
}

export function headerColumnOf(text: string): Column | null {
  const label = normLabel(text);
  for (const [column, pattern] of HEADER_LABELS) if (pattern.test(label)) return column;
  return null;
}

/** The first row that names at least three known columns, among them a description and a number column. */
export function findHeader(rows: readonly Row[]): Header | null {
  for (const row of rows) {
    if (row.cells.length < 3) continue;
    const columns: HeaderColumn[] = [];
    for (const cell of row.cells) {
      const column = headerColumnOf(cell.text);
      if (column && !columns.some((c) => c.column === column)) {
        columns.push({ column, col: cell.col, x: cell.x, label: normLabel(cell.text) });
      }
    }
    const has = (c: Column) => columns.some((h) => h.column === c);
    if (
      columns.length >= 3 &&
      has('description') &&
      (has('quantity') || has('unitPrice') || has('amount'))
    ) {
      return { row: row.index, columns };
    }
  }
  return null;
}

/** A header given by a template: the row whose normalized cells contain every mapped label. */
export function findHeaderByLabels(
  rows: readonly Row[],
  mapping: Readonly<Record<string, Column>>,
): Header | null {
  const wanted = Object.keys(mapping);
  if (wanted.length === 0) return null;
  for (const row of rows) {
    const labels = new Map(row.cells.map((c) => [normLabel(c.text), c] as const));
    if (!wanted.every((w) => labels.has(w))) continue;
    const columns = wanted.map((label) => {
      const cell = labels.get(label) as Cell;
      return { column: mapping[label] as Column, col: cell.col, x: cell.x, label };
    });
    return { row: row.index, columns };
  }
  return null;
}

/** A data cell → the header column it belongs to: by position where both have one (PDF), else by column. */
function columnFor(cell: Cell, header: Header): Column | null {
  const byX = header.columns.every((c) => c.x !== undefined) && cell.x !== undefined;
  if (byX) {
    // The nearest header by left edge. Right-aligned numbers start a little left or right of their header;
    // a column is never closer to a neighbour's header than to its own in a readable layout.
    let best: HeaderColumn | null = null;
    for (const c of header.columns) {
      if (!best || Math.abs((c.x ?? 0) - cell.x) < Math.abs((best.x ?? 0) - cell.x)) best = c;
    }
    return best?.column ?? null;
  }
  return header.columns.find((c) => c.col === cell.col)?.column ?? null;
}

function isHeaderAgain(row: Row, header: Header): boolean {
  const labels = new Set(row.cells.map((c) => normLabel(c.text)));
  return (
    header.columns.filter((c) => labels.has(c.label)).length >= Math.min(3, header.columns.length)
  );
}

const reasonsOf = (parsed: Parsed, base: ConfidenceReason): ConfidenceReason[] =>
  parsed.ambiguous ? [base, 'locale_guessed'] : [base];

export interface TableResult {
  readonly lines: LineDraft[];
  readonly allowances: AdjustmentDraft[];
  /** Row indexes that were read as lines or line-table allowances. */
  readonly used: ReadonlySet<number>;
}

/**
 * Reads the lines below `header`. `base` is the reason for a value found in its column (label_and_format for rules,
 * template_locator for a template).
 */
export function readLines(
  rows: readonly Row[],
  header: Header,
  locale: Locale,
  base: ConfidenceReason,
): TableResult {
  const lines: LineDraft[] = [];
  const allowances: AdjustmentDraft[] = [];
  const used = new Set<number>();
  const value = (v: string, parsed: Parsed | null = null): FieldValue =>
    parsed
      ? { ...ruleValue(v), reasons: reasonsOf(parsed, base) }
      : { ...ruleValue(v), reasons: [base] };

  for (const row of rows.slice(header.row + 1)) {
    if (isStopRow(row)) break;
    if (isHeaderAgain(row, header)) continue;
    const byColumn = new Map<Column, Cell[]>();
    for (const cell of row.cells) {
      const column = columnFor(cell, header);
      if (column) byColumn.set(column, [...(byColumn.get(column) ?? []), cell]);
    }
    const text = (c: Column) =>
      (byColumn.get(c) ?? [])
        .map((cell) => cell.text)
        .join(' ')
        .trim();
    const numeric = (c: Column) =>
      (byColumn.get(c) ?? []).every((cell) => cell.numeric) && byColumn.has(c);
    const description = text('description');
    if (!description || NOT_A_LINE.test(normLabel(description))) continue;

    const { number: qtyText, unit: unitInQty } = splitQuantityUnit(text('quantity'));
    const quantity = qtyText ? parseQuantityText(qtyText, locale, numeric('quantity')) : null;
    const price = text('unitPrice')
      ? parseUnitPriceText(text('unitPrice'), locale, numeric('unitPrice'))
      : null;
    const amount = text('amount') ? parseAmount(text('amount'), locale, numeric('amount')) : null;

    // A discount written as a line ("Rabatt 5 %  -10,00"): a document level allowance, not a line.
    if (ALLOWANCE_LABEL.test(normLabel(description)) && amount?.value.startsWith('-')) {
      allowances.push({ reason: value(description), amount: value(amount.value.slice(1), amount) });
      used.add(row.index);
      continue;
    }
    if (!quantity && !price) continue;

    const line: LineDraft = {
      fields: { name: value(description) },
      printedAmount: amount?.value ?? null,
    };
    if (quantity) line.fields.quantity = value(quantity.value, quantity);
    if (price) line.fields.unitPrice = value(price.value, price);
    const unit = unitCode(text('unit') || unitInQty || '');
    if (unit) line.fields.unitCode = value(unit);
    const vatText = text('vat');
    const rate = vatText ? parseVatRateText(vatText, locale, numeric('vat')) : null;
    if (rate)
      line.fields.vatRate = {
        ...value(rate.value),
        reasons: rate.ambiguous ? [base, 'label_ambiguous'] : [base],
      };
    lines.push(line);
    used.add(row.index);
  }
  return { lines, allowances, used };
}

/** Lines without a VAT column: one rate printed in the totals applies to all, by position only. */
export function fillSingleRate(draft: Draft): void {
  if (draft.rates.size !== 1) return;
  const [rate] = [...draft.rates] as [string];
  for (const line of draft.lines) {
    line.fields.vatRate ??= ruleValue(rate, 'position_only');
  }
  for (const adjustment of [...draft.allowances, ...draft.charges]) {
    adjustment.vatRate ??= ruleValue(rate, 'position_only');
  }
}
