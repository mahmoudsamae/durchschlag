import { type Draft, type FieldValue, ruleValue } from './draft.js';
import {
  AMBIGUOUS_DATE_LABEL,
  BUYER_BLOCK_LABEL,
  BUYER_VAT_LABEL,
  COUNTRIES,
  CREDIT_NOTE,
  SELF_BILLING_TITLE,
  ENGLISH_HINTS,
  GERMAN_HINTS,
  INVOICE_TITLE,
  SCALAR_LABELS,
} from './lexicon.js';
import { type Locale, parseDate } from './parse.js';
import { type Cell, hasDigit, normLabel, type Row, splitLabel } from './rows.js';

// Header fields of Tier 1a (ADR-0014): document type, dates, buyer reference, buyer address. A value is taken from
// the label's own cell ("Rechnungsdatum: 14.12.2026"), the next cell in its row, or the cell below it, in that order.
// The first label in reading order wins.

export type Via = 'same' | 'right' | 'below';

export interface Found {
  readonly text: string;
  readonly via: Via;
}

/** The label of a cell (before a colon, or the whole digit-free text) and what follows it in the same cell. */
export function cellLabel(cell: Cell): { label: string; rest: string } | null {
  const split = splitLabel(cell.text);
  if (split) return { label: normLabel(split.label), rest: split.rest };
  if (hasDigit(cell.text) || cell.text.length > 60) return null;
  return { label: normLabel(cell.text), rest: '' };
}

/** The cell below `cell`: in the next row, the same column (or the nearest x). */
export function cellBelow(rows: readonly Row[], row: Row, cell: Cell): Cell | undefined {
  const next = rows[row.index + 1];
  if (!next) return undefined;
  if (cell.x !== undefined && next.cells.every((c) => c.x !== undefined)) {
    return next.cells.find((c) => Math.abs((c.x ?? 0) - (cell.x ?? 0)) < 30);
  }
  return next.cells.find((c) => c.col === cell.col);
}

/**
 * Candidate values for a label cell, in order of preference. A cell to the right or below that carries its own label
 * ("Leistungsdatum: 12.12.") is another field, never this one's value.
 */
export function candidates(rows: readonly Row[], row: Row, index: number, rest: string): Found[] {
  const out: Found[] = [];
  if (rest.trim()) out.push({ text: rest.trim(), via: 'same' });
  const right = row.cells[index + 1];
  if (right && !splitLabel(right.text)) out.push({ text: right.text, via: 'right' });
  const cell = row.cells[index];
  const below = cell ? cellBelow(rows, row, cell) : undefined;
  if (below && !splitLabel(below.text)) out.push({ text: below.text, via: 'below' });
  return out;
}

export function detectLocale(rows: readonly Row[]): Locale {
  let en = 0;
  let de = 0;
  for (const row of rows) {
    for (const cell of row.cells) {
      const text = normLabel(cell.text);
      if (ENGLISH_HINTS.test(text)) en++;
      if (GERMAN_HINTS.test(text)) de++;
    }
  }
  return en > de ? 'en' : 'de';
}

const LEITWEG = /^\d{2,12}(-[0-9A-Za-z]{1,30})?-\d{2}$/;

/** Each label match, in reading order: the field it names and its value candidates. */
function* labelled(rows: readonly Row[]) {
  for (const row of rows) {
    for (const [index, cell] of row.cells.entries()) {
      const parts = cellLabel(cell);
      if (!parts?.label) continue;
      yield { row, index, label: parts.label, found: candidates(rows, row, index, parts.rest) };
    }
  }
}

export function readScalars(rows: readonly Row[], draft: Draft): void {
  const set = (field: keyof Draft['scalars'], value: FieldValue) => {
    draft.scalars[field] ??= value;
  };
  let ambiguousIssue: FieldValue | null = null;
  for (const { label, found } of labelled(rows)) {
    const date = () => {
      for (const f of found) {
        const parsed = parseDate(f.text);
        if (parsed) return parsed;
      }
      return null;
    };
    for (const field of ['issueDate', 'deliveryDate', 'dueDate'] as const) {
      if (!SCALAR_LABELS[field].test(label)) continue;
      const parsed = date();
      if (parsed)
        set(
          field,
          ruleValue(parsed.value, ...(parsed.ambiguous ? (['date_ambiguous'] as const) : [])),
        );
    }
    if (AMBIGUOUS_DATE_LABEL.test(label) && !ambiguousIssue) {
      const parsed = date();
      if (parsed) ambiguousIssue = ruleValue(parsed.value, 'label_ambiguous');
    }
    if (SCALAR_LABELS.leitwegId.test(label)) {
      const value = found.map((f) => f.text.trim()).find((t) => LEITWEG.test(t));
      // A Leitweg-ID is the buyer reference of XRechnung and beats a customer number.
      if (value) draft.scalars.buyerReference = ruleValue(value);
    } else if (SCALAR_LABELS.buyerReference.test(label)) {
      const value = found
        .map((f) => f.text.trim())
        .find((t) => t && t.length <= 60 && !splitLabel(t));
      if (value) set('buyerReference', ruleValue(value));
    }
  }
  if (ambiguousIssue) set('issueDate', ambiguousIssue);

  for (const row of rows) {
    for (const cell of row.cells) {
      const text = normLabel(cell.text);
      if (CREDIT_NOTE.test(text)) {
        draft.scalars.documentType = ruleValue('381');
        return;
      }
      if (SELF_BILLING_TITLE.test(text)) draft.selfBillingTitle = true;
      else if (INVOICE_TITLE.test(text)) set('documentType', ruleValue('380'));
    }
  }
}

const ATTENTION = /^(z ?hd|zhd|zu händen|attn|attention|c\/o|abteilung|abt|dept)\b/i;
const POSTAL_DE = /^(?:(?:D|DE|A|AT)-)?(\d{4,5})\s+(\S.*)$/;
const POSTAL_UK = /^(.+?)\s+([A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})$/i;
const VAT_ID = /\b([A-Z]{2}[A-Z0-9]{8,12})\b/;
const EMAIL = /\b[^\s@:]+@[^\s@]+\.[a-z]{2,}\b/i;
const STOP = /:/;

/** The buyer block: the lines under a buyer label ("Rechnung an", "Bill to"), same column, up to six. */
export function readBuyer(rows: readonly Row[], locale: Locale, draft: Draft): void {
  const block = buyerBlock(rows);
  if (block) assignBuyerLines(block.lines, locale, draft);
  readBuyerVatId(rows, draft);
}

/** The raw lines of the first buyer block, or null. */
export function buyerBlock(
  rows: readonly Row[],
): { label: string; via: Via; lines: string[] } | null {
  for (const row of rows) {
    for (const cell of row.cells) {
      const parts = cellLabel(cell);
      if (!parts || !BUYER_BLOCK_LABEL.test(parts.label)) continue;
      return { label: parts.label, ...linesUnder(rows, row, cell, parts.rest) };
    }
  }
  return null;
}

/** The lines of an address block under a label cell (and after its colon), same column, up to six. */
export function linesUnder(
  rows: readonly Row[],
  row: Row,
  cell: Cell,
  rest: string,
): { via: Via; lines: string[] } {
  const lines: string[] = [];
  if (rest) lines.push(...rest.split(/\s*,\s*/));
  let current: Cell = cell;
  let currentRow: Row = row;
  for (let n = 0; n < 6; n++) {
    const below = cellBelow(rows, currentRow, current);
    const nextRow = rows[currentRow.index + 1];
    if (!below || !nextRow) break;
    if (STOP.test(below.text) && !EMAIL.test(below.text)) break;
    lines.push(below.text);
    current = below;
    currentRow = nextRow;
  }
  // One line with commas ("Example Ltd, 12 High Street, London"): its parts are the lines.
  if (lines.length === 1 && lines.join('').includes(','))
    lines.splice(0, 1, ...lines.join('').split(/\s*,\s*/));
  return { via: rest ? 'same' : 'below', lines };
}

export function assignBuyerLines(lines: readonly string[], locale: Locale, draft: Draft): void {
  const buyer = draft.buyer;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (!buyer.name) {
      if (!ATTENTION.test(line) && !hasDigit(line)) buyer.name = ruleValue(line);
      continue;
    }
    if (ATTENTION.test(line)) continue;
    const email = EMAIL.exec(line);
    if (email) {
      buyer.email ??= ruleValue(email[0]);
      continue;
    }
    const country = COUNTRIES[line.toLowerCase()];
    if (country) {
      buyer.country = ruleValue(country);
      continue;
    }
    const vat = /ust|vat|tax/i.test(line) ? VAT_ID.exec(line.replace(/\s/g, '')) : null;
    if (vat) {
      buyer.vatId ??= ruleValue(vat[1] ?? '');
      continue;
    }
    const de = POSTAL_DE.exec(line);
    if (de && buyer.street) {
      buyer.postalCode ??= ruleValue(de[1] ?? '');
      buyer.city ??= ruleValue((de[2] ?? '').trim());
      continue;
    }
    const uk = POSTAL_UK.exec(line);
    if (uk && buyer.street) {
      buyer.city ??= ruleValue((uk[1] ?? '').trim());
      buyer.postalCode ??= ruleValue((uk[2] ?? '').toUpperCase());
      continue;
    }
    if (!buyer.street && hasDigit(line) && /[a-zäöü]/i.test(line)) buyer.street = ruleValue(line);
  }
  // A German five-digit postcode in a German document: Germany, by position only (must be looked at).
  if (
    !buyer.country &&
    buyer.postalCode &&
    /^\d{5}$/.test(buyer.postalCode.value) &&
    locale === 'de'
  ) {
    buyer.country = ruleValue('DE', 'position_only');
  }
}

/** The buyer's VAT id only under a label that says it is the buyer's (the seller's is on every invoice). */
function readBuyerVatId(rows: readonly Row[], draft: Draft): void {
  if (draft.buyer.vatId) return;
  for (const { label, found } of labelled(rows)) {
    if (!BUYER_VAT_LABEL.test(label)) continue;
    for (const f of found) {
      const m = VAT_ID.exec(f.text.replace(/\s/g, ''));
      if (m) {
        draft.buyer.vatId = ruleValue(m[1] ?? '');
        return;
      }
    }
  }
}
