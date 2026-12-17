import { createHash } from 'node:crypto';

import {
  type ExtractionResult,
  parsePrice,
  parseQuantity,
  type TextModel,
} from '@durchschlag/core';
import { z } from 'zod';

import { BUYER_FIELDS, type BuyerField, type Draft, ruleValue } from './rules/draft.js';
import { assignBuyerLines, candidates, cellLabel, linesUnder, type Via } from './rules/fields.js';
import { type Column, HEADER_LABELS } from './rules/lexicon.js';
import {
  type Locale,
  parseDate,
  parseNumber,
  parseVatRateText,
  splitQuantityUnit,
  unitCode,
} from './rules/parse.js';
import { type Cell, hasDigit, normLabel, type Row, rowsOf, splitLabel } from './rules/rows.js';
import { findHeader, findHeaderByLabels, readLines } from './rules/table.js';

// Tier 1b: layout fingerprints and templates (ADR-0014).
//
// A fingerprint is a hash of the document's STRUCTURE: its labels (text before a colon, or a known label), where
// they sit relative to the line table, and the line table's header. Values never go in: a cell with a digit is not a
// label, line item rows are skipped, so the same layout with other values, dates or more lines has the same hash.
//
// A template is learned only when a person confirms a review (never automatically) and stores LOCATORS: which label
// a field sits next to, and which header names which column. It is validated so that a label can never carry a
// value (no digits, at most 60 characters). Learning uses the confirmed values only to find where they are printed;
// the values are not stored.

export const FINGERPRINT_VERSION = 1;

const COLUMNS = HEADER_LABELS.map(([c]) => c) as [Column, ...Column[]];

const LabelSchema = z
  .string()
  .min(1)
  .max(60)
  .regex(/^[^\d]+$/, 'a label never contains a digit');

const LocatorSchema = z.strictObject({
  label: LabelSchema,
  via: z.enum(['same', 'right', 'below']),
});

export const TemplateMappingSchema = z.strictObject({
  version: z.literal(1),
  scalars: z.strictObject({
    issueDate: LocatorSchema.optional(),
    dueDate: LocatorSchema.optional(),
    deliveryDate: LocatorSchema.optional(),
    buyerReference: LocatorSchema.optional(),
  }),
  buyer: z
    .strictObject({
      label: LabelSchema,
      /** Line index inside the block, per buyer field. */
      fields: z.partialRecord(z.enum(BUYER_FIELDS), z.number().int().min(0).max(8)),
    })
    .optional(),
  /** Header label → column. */
  columns: z.record(LabelSchema, z.enum(COLUMNS)).optional(),
});
export type TemplateMapping = z.infer<typeof TemplateMappingSchema>;

type ScalarKey = keyof TemplateMapping['scalars'];
const DATE_FIELDS = ['issueDate', 'dueDate', 'deliveryDate'] as const;

// --- Fingerprint ------------------------------------------------------------------------------------------------

/** A label-like cell: the digit-free part before a colon ("Rechnungsdatum: …", "Kunde:"). */
function structuralLabel(cell: Cell): string | null {
  const split = splitLabel(cell.text);
  if (split) return normLabel(split.label) || null;
  return null;
}

/** Rows that look like line items: three or more cells and at least one number. They never shape the hash. */
const isItemLike = (row: Row) => row.cells.length >= 3 && row.cells.some((c) => hasDigit(c.text));

export function fingerprintOf(model: TextModel): string | null {
  const rows = rowsOf(model);
  if (rows.length === 0) return null;
  // The line table header: a known one, else the first row of three or more digit-free cells. Every cell of it is
  // kept (unknown ones too), so a moved or renamed column changes the hash.
  const known = findHeader(rows);
  const headerRow = known
    ? rows[known.row]
    : rows.find((r) => r.cells.length >= 3 && r.cells.every((c) => !hasDigit(c.text)));
  const headerIndex = headerRow?.index ?? -1;
  const labels: Array<[string, 'above' | 'below', number]> = [];
  for (const row of rows) {
    if (row.index === headerIndex || isItemLike(row)) continue;
    for (const cell of row.cells) {
      const label = structuralLabel(cell);
      if (label)
        labels.push([
          label,
          headerIndex >= 0 && row.index > headerIndex ? 'below' : 'above',
          cell.col,
        ]);
    }
  }
  const shape = {
    v: FINGERPRINT_VERSION,
    format: model.format,
    header: headerRow ? headerRow.cells.map((c) => normLabel(c.text)) : [],
    labels,
  };
  return createHash('sha256').update(JSON.stringify(shape)).digest('hex');
}

// --- Learn ------------------------------------------------------------------------------------------------------

const sameNumber = (a: string, b: string, kind: 'quantity' | 'price'): boolean => {
  const parse = kind === 'quantity' ? parseQuantity : parsePrice;
  const x = parse(a);
  const y = parse(b);
  return x.ok && y.ok && x.value === y.value;
};

const sameText = (a: string, b: string) =>
  a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

/** Where a confirmed value is printed: the label next to it and how it is reached, or null. */
function locate(
  rows: readonly Row[],
  matches: (text: string) => boolean,
): { label: string; via: Via } | null {
  // A value's own label (same cell, or the cell to its left) wins over a label above it, in the whole document:
  // "Rechnungsdatum: 14.12." above "Leistungsdatum: 12.12." must not become the locator of the delivery date.
  for (const pass of [['same', 'right'], ['below']] as const) {
    for (const row of rows) {
      for (const [index, cell] of row.cells.entries()) {
        const parts = cellLabel(cell);
        if (!parts?.label || parts.label.length > 60 || hasDigit(parts.label)) continue;
        for (const found of candidates(rows, row, index, parts.rest)) {
          if (!(pass as readonly Via[]).includes(found.via)) continue;
          if (matches(found.text)) return { label: parts.label, via: found.via };
        }
      }
    }
  }
  return null;
}

/**
 * Learns a template from a confirmed review. `confirmed` is what the person approved (values only, confidence is
 * ignored). Returns null when nothing could be located: there is nothing to remember.
 */
export function learnTemplate(
  model: TextModel,
  confirmed: ExtractionResult,
  locale: Locale,
): TemplateMapping | null {
  const rows = rowsOf(model);
  const scalars: TemplateMapping['scalars'] = {};
  for (const field of DATE_FIELDS) {
    const value = confirmed[field]?.value;
    if (!value) continue;
    const at = locate(rows, (text) => parseDate(text)?.value === value);
    if (at) scalars[field] = at;
  }
  const reference = confirmed.buyerReference?.value;
  if (reference) {
    const at = locate(rows, (text) => sameText(text, reference));
    if (at) scalars.buyerReference = at;
  }

  const mapping: TemplateMapping = { version: 1, scalars };
  const buyer = learnBuyer(rows, confirmed);
  if (buyer) mapping.buyer = buyer;
  const columns = learnColumns(rows, confirmed, locale);
  if (columns) mapping.columns = columns;

  const empty = Object.keys(scalars).length === 0 && !mapping.buyer && !mapping.columns;
  return empty ? null : TemplateMappingSchema.parse(mapping);
}

function learnBuyer(
  rows: readonly Row[],
  confirmed: ExtractionResult,
): TemplateMapping['buyer'] | null {
  const name = confirmed.buyer?.name?.value;
  if (!name) return null;
  for (const row of rows) {
    for (const cell of row.cells) {
      const parts = cellLabel(cell);
      if (!parts?.label || hasDigit(parts.label)) continue;
      const { lines } = linesUnder(rows, row, cell, parts.rest);
      const nameAt = lines.findIndex((l) => sameText(l, name));
      if (nameAt < 0) continue;
      const fields: Partial<Record<BuyerField, number>> = { name: nameAt };
      for (const field of BUYER_FIELDS) {
        const value = confirmed.buyer?.[field]?.value;
        if (!value || field === 'name') continue;
        const at = lines.findIndex(
          (l, i) => i !== nameAt && l.toLowerCase().includes(value.toLowerCase()),
        );
        if (at >= 0) fields[field] = at;
      }
      return { label: parts.label, fields };
    }
  }
  return null;
}

function learnColumns(
  rows: readonly Row[],
  confirmed: ExtractionResult,
  locale: Locale,
): Record<string, Column> | null {
  const first = confirmed.lines[0];
  const name = first?.name?.value;
  if (!first || !name) return null;
  const dataRow = rows.find((r) => r.cells.some((c) => sameText(c.text, name)));
  if (!dataRow) return null;
  // The header: the nearest row above with two or more digit-free cells.
  const header = rows
    .slice(0, dataRow.index)
    .reverse()
    .find((r) => r.cells.length >= 2 && r.cells.every((c) => !hasDigit(c.text)));
  if (!header) return null;

  const columns: Record<string, Column> = {};
  for (const h of header.cells) {
    const data =
      h.x !== undefined && dataRow.cells.every((c) => c.x !== undefined)
        ? nearestByX(dataRow.cells, h)
        : dataRow.cells.find((c) => c.col === h.col);
    if (!data) continue;
    const label = normLabel(h.text);
    if (!label || hasDigit(label)) continue;
    const { number, unit } = splitQuantityUnit(data.text);
    const n = parseNumber(number, locale, data.numeric)?.value;
    if (sameText(data.text, name)) columns[label] = 'description';
    else if (n && first.quantity && sameNumber(n, first.quantity.value, 'quantity'))
      columns[label] = 'quantity';
    else if (n && first.unitPrice && sameNumber(n, first.unitPrice.value, 'price'))
      columns[label] = 'unitPrice';
    else if (
      first.vatRate &&
      parseVatRateText(data.text, locale, data.numeric)?.value === first.vatRate.value
    ) {
      columns[label] = 'vat';
    } else if (first.unitCode && unitCode(unit ?? data.text) === first.unitCode.value)
      columns[label] = 'unit';
  }
  const kinds = new Set(Object.values(columns));
  return kinds.has('description') && (kinds.has('quantity') || kinds.has('unitPrice'))
    ? columns
    : null;
}

function nearestByX(cells: readonly Cell[], header: Cell): Cell | undefined {
  let best: Cell | undefined;
  for (const c of cells) {
    if (!best || Math.abs((c.x ?? 0) - (header.x ?? 0)) < Math.abs((best.x ?? 0) - (header.x ?? 0)))
      best = c;
  }
  return best;
}

// --- Apply ------------------------------------------------------------------------------------------------------

/** Fills a draft from a template. Only what the locators find is set; every value is parsed like a rule value. */
export function applyTemplate(
  model: TextModel,
  mapping: TemplateMapping,
  locale: Locale,
  draft: Draft,
): number {
  const rows = rowsOf(model);
  let found = 0;
  const value = (v: string) => {
    found++;
    return ruleValue(v, 'template_locator');
  };
  for (const [field, locator] of Object.entries(mapping.scalars) as Array<
    [ScalarKey, z.infer<typeof LocatorSchema>]
  >) {
    const text = read(rows, locator);
    if (text === null) continue;
    if (field === 'buyerReference') {
      if (text.trim() && text.length <= 60) {
        draft.scalars.buyerReference = { ...value(text.trim()), source: 'template' };
      }
    } else {
      const parsed = parseDate(text);
      if (parsed) {
        draft.scalars[field] = {
          ...value(parsed.value),
          reasons: parsed.ambiguous ? ['template_locator', 'date_ambiguous'] : ['template_locator'],
          source: 'template',
        };
      }
    }
  }

  if (mapping.buyer) {
    const lines = blockLines(rows, mapping.buyer.label);
    if (lines) {
      const picked: string[] = [];
      for (const [field, index] of Object.entries(mapping.buyer.fields) as Array<
        [BuyerField, number]
      >) {
        const line = lines[index];
        if (line === undefined) continue;
        if (field === 'name') {
          draft.buyer.name = { ...value(line.trim()), source: 'template' };
        } else picked[index] = line;
      }
      // Street, postcode, city, country and contact are parsed from their lines exactly like the rules do.
      const parsed: Draft = { ...draft, buyer: { name: ruleValue('') } };
      assignBuyerLines(
        Object.values(picked), // in line order, without the holes of fields not in the template
        locale,
        parsed,
      );
      for (const field of BUYER_FIELDS) {
        const v = parsed.buyer[field];
        if (field === 'name' || !v || mapping.buyer.fields[field] === undefined) continue;
        draft.buyer[field] = { ...v, reasons: ['template_locator'], source: 'template' };
        found++;
      }
    }
  }

  if (mapping.columns) {
    const header = findHeaderByLabels(rows, mapping.columns);
    if (header) {
      const table = readLines(rows, header, locale, 'template_locator');
      if (table.lines.length > 0) {
        for (const line of table.lines) {
          for (const f of Object.values(line.fields)) f.source = 'template';
        }
        draft.lines = table.lines;
        found += table.lines.length;
      }
    }
  }
  return found;
}

function read(rows: readonly Row[], locator: { label: string; via: Via }): string | null {
  for (const row of rows) {
    for (const [index, cell] of row.cells.entries()) {
      const parts = cellLabel(cell);
      if (parts?.label !== locator.label) continue;
      const found = candidates(rows, row, index, parts.rest).find((f) => f.via === locator.via);
      if (found) return found.text;
    }
  }
  return null;
}

function blockLines(rows: readonly Row[], label: string): string[] | null {
  for (const row of rows) {
    for (const cell of row.cells) {
      const parts = cellLabel(cell);
      if (parts?.label === label) return linesUnder(rows, row, cell, parts.rest).lines;
    }
  }
  return null;
}
