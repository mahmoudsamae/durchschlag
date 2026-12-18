import {
  type ExtractionResult,
  parseCents,
  parseVatRate,
  type PrintedTotals,
} from '@durchschlag/core';

import { crossCheck } from '../rules/crosscheck.js';
import { emptyDraft, type FieldValue, type LineField } from '../rules/draft.js';

// The deterministic checks every extraction answer passes before it is used (ADR-0001: code decides, ADR-0015). The
// same arithmetic as the rules' cross-check (packages/core, integer cents), plus two checks that only make sense for a
// model's answer: the VAT rate must be one we know, and 0 % must not stand next to a printed VAT amount. A failed check
// rejects the answer; it is never repaired.

/** VAT rates (percent) accepted from a model. Others go to a person. */
export const ALLOWED_VAT_RATES: readonly string[] = ['0', '7', '19'];

/** The allowed rates as parsed values, so "19", "19.0" and "19.00" are the same rate. */
const ALLOWED = new Set(
  ALLOWED_VAT_RATES.map((r) => {
    const p = parseVatRate(r);
    if (!p.ok) throw new Error('ALLOWED_VAT_RATES holds an invalid rate');
    return p.value;
  }),
);

export const CHECK_FAILURES = [
  'totals_mismatch', // lines do not add up to the printed totals, or VAT per rate differs from the printed VAT
  'vat_rate_not_allowed',
  'vat_zero_but_tax_printed', // every rate is 0 % while the document prints a VAT amount
  'date_implausible',
] as const;
export type CheckFailure = (typeof CHECK_FAILURES)[number];

const field = (value: string): FieldValue => ({ value, reasons: [], source: 'ai' });

const isoToDate = (iso: string): Date => new Date(`${iso}T00:00:00Z`);

/** A date a current invoice can have: not more than 10 years back, not more than 1 year ahead. */
function plausibleDate(iso: string, today: Date): boolean {
  const d = isoToDate(iso);
  if (Number.isNaN(d.getTime())) return false;
  const back = new Date(today);
  back.setUTCFullYear(back.getUTCFullYear() - 10);
  const ahead = new Date(today);
  ahead.setUTCFullYear(ahead.getUTCFullYear() + 1);
  return d >= back && d <= ahead;
}

/** The rate as a parsed value, or null. */
const parsedRate = (value: string) => {
  const r = parseVatRate(value);
  return r.ok ? r.value : null;
};

/**
 * The failures of `result`, empty when it passes. `printed` are the totals read from the document by the rules (not by
 * the model); a check that needs a printed number the rules did not find is skipped, not assumed.
 */
export function checkAnswer(
  result: ExtractionResult,
  printed: PrintedTotals,
  today: Date,
): CheckFailure[] {
  const failures = new Set<CheckFailure>();

  // Sums and VAT: reuse the rules' cross-check, which flags fields instead of failing.
  const draft = emptyDraft();
  draft.printed = { ...printed };
  for (const line of result.lines) {
    const fields: Partial<Record<LineField, FieldValue>> = {};
    for (const key of ['name', 'quantity', 'unitCode', 'unitPrice', 'vatRate'] as const) {
      const v = line[key]?.value;
      if (v !== undefined) fields[key] = field(v);
    }
    draft.lines.push({ fields, printedAmount: null });
  }
  const adjustments = (list: ExtractionResult['allowances']) =>
    list.map((a) => ({
      ...(a.amount ? { amount: field(a.amount.value) } : {}),
      ...(a.vatRate ? { vatRate: field(a.vatRate.value) } : {}),
    }));
  draft.allowances = adjustments(result.allowances);
  draft.charges = adjustments(result.charges);
  crossCheck(draft);
  const flagged = [
    ...draft.lines.flatMap((l) => Object.values(l.fields)),
    ...[...draft.allowances, ...draft.charges].flatMap((a) => [a.amount, a.vatRate]),
  ];
  if (flagged.some((f) => f?.reasons.includes('totals_mismatch'))) failures.add('totals_mismatch');

  // VAT rate set, and 0 % against a printed VAT amount.
  const rates = [
    ...result.lines.map((l) => l.vatRate?.value),
    ...[...result.allowances, ...result.charges].map((a) => a.vatRate?.value),
  ].filter((v): v is string => v !== undefined);
  const canonical = rates.map(parsedRate);
  if (canonical.some((r) => r === null || !ALLOWED.has(r)))
    failures.add('vat_rate_not_allowed');
  const tax = printed.taxTotal === null ? null : parseCents(printed.taxTotal);
  if (tax?.ok && tax.value > 0 && canonical.length > 0 && canonical.every((r) => r === 0n))
    failures.add('vat_zero_but_tax_printed');

  // Dates.
  const { issueDate, dueDate, deliveryDate } = result;
  for (const d of [issueDate, dueDate, deliveryDate])
    if (d && !plausibleDate(d.value, today)) failures.add('date_implausible');
  if (issueDate && dueDate && isoToDate(dueDate.value) < isoToDate(issueDate.value))
    failures.add('date_implausible');

  return [...failures];
}
