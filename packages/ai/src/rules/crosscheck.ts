import {
  addCents,
  type Cents,
  lineNetCents,
  parseCents,
  parsePrice,
  parseQuantity,
  parseVatRate,
  subCents,
  sumCents,
  vatAmountCents,
  ZERO_CENTS,
} from '@durchschlag/core';

import type { AdjustmentDraft, Draft, FieldValue } from './draft.js';

// Cross-check of the extracted lines against the printed totals (ADR-0014). All arithmetic is core's (integer
// cents, ADR-0007); this file only decides which fields lose confidence when the numbers do not reconcile:
//  - a line whose quantity × unit price differs from its printed amount: that line's quantity and unit price;
//  - the sum of the lines (± adjustments) differs from the printed line total or net total: every quantity, unit
//    price and adjustment amount;
//  - the VAT computed per rate differs from the printed VAT: every VAT rate.
// A check that lacks a printed number or a value is skipped, never assumed to pass or fail.

const flag = (field: FieldValue | undefined) => {
  if (field && !field.reasons.includes('totals_mismatch')) field.reasons.push('totals_mismatch');
};

const cents = (value: string | null | undefined): Cents | null => {
  if (value === null || value === undefined) return null;
  const r = parseCents(value);
  return r.ok ? r.value : null;
};

function lineNet(fields: Draft['lines'][number]['fields']): Cents | null {
  const q = fields.quantity ? parseQuantity(fields.quantity.value) : null;
  const p = fields.unitPrice ? parsePrice(fields.unitPrice.value) : null;
  return q?.ok && p?.ok ? lineNetCents(q.value, p.value) : null;
}

const adjustmentCents = (list: readonly AdjustmentDraft[]) =>
  list.map((a) => cents(a.amount?.value));

export function crossCheck(draft: Draft): void {
  const nets = draft.lines.map((line) => {
    const net = lineNet(line.fields);
    const printed = cents(line.printedAmount);
    if (net !== null && printed !== null && net !== printed) {
      flag(line.fields.quantity);
      flag(line.fields.unitPrice);
    }
    return net;
  });
  if (nets.length === 0 || nets.some((n) => n === null)) return;
  const lineTotal = sumCents(nets as Cents[]);

  const allowances = adjustmentCents(draft.allowances);
  const charges = adjustmentCents(draft.charges);
  const adjustmentsKnown = [...allowances, ...charges].every((c) => c !== null);
  const net = adjustmentsKnown
    ? addCents(subCents(lineTotal, sumCents(allowances as Cents[])), sumCents(charges as Cents[]))
    : null;

  const printedLine = cents(draft.printed.lineTotal);
  const printedNet = cents(draft.printed.taxExclusive);
  const mismatch =
    (printedLine !== null && printedLine !== lineTotal) ||
    (printedNet !== null && net !== null && printedNet !== net) ||
    // Without a separate line total, a net total that equals neither sum is a mismatch too.
    (printedLine === null && printedNet !== null && net === null && printedNet !== lineTotal);
  if (mismatch) {
    for (const line of draft.lines) {
      flag(line.fields.quantity);
      flag(line.fields.unitPrice);
    }
    for (const a of [...draft.allowances, ...draft.charges]) flag(a.amount);
  }

  // VAT per rate group, rounded per group as EN 16931 does.
  const printedTax = cents(draft.printed.taxTotal);
  if (printedTax === null || !adjustmentsKnown) return;
  const groups = new Map<string, Cents>();
  const add = (rate: FieldValue | undefined, amount: Cents | null, sign: 1 | -1): boolean => {
    if (!rate || amount === null) return false;
    const key = rate.value;
    const base = groups.get(key) ?? ZERO_CENTS;
    groups.set(key, sign === 1 ? addCents(base, amount) : subCents(base, amount));
    return true;
  };
  const complete =
    draft.lines.every((line, i) => add(line.fields.vatRate, nets[i] ?? null, 1)) &&
    draft.allowances.every((a, i) => add(a.vatRate, allowances[i] ?? null, -1)) &&
    draft.charges.every((c, i) => add(c.vatRate, charges[i] ?? null, 1));
  if (!complete) return;
  let tax = ZERO_CENTS;
  for (const [rate, base] of groups) {
    const r = parseVatRate(rate);
    if (!r.ok) return;
    tax = addCents(tax, vatAmountCents(base, r.value));
  }
  if (tax !== printedTax) {
    for (const line of draft.lines) flag(line.fields.vatRate);
    for (const a of [...draft.allowances, ...draft.charges]) flag(a.vatRate);
  }
}
