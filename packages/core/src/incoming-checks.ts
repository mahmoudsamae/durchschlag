import {
  divRoundHalfAwayFromZero,
  parsePrice,
  parseQuantity,
  parseScaledDecimal,
  parseVatRate,
  PRICE_SCALE,
} from './decimal.js';
import type {
  IncomingAdjustment,
  IncomingInvoice,
  IncomingLine,
  IncomingSkonto,
} from './incoming.js';
import {
  addCents,
  type Cents,
  cents,
  formatCents,
  parseCents,
  subCents,
  ZERO_CENTS,
} from './money.js';
import { vatAmountCents } from './vat.js';

// Arithmetic on a RECEIVED invoice (ADR-0021). It only compares: the document is never corrected. Every value is
// computed from the printed values it is made of, so that one wrong number gives one finding and not a chain of
// them. What cannot be computed exactly in cents (a missing value, more decimals than the engine holds) is listed as
// unchecked, never reported as a difference.

export interface IncomingTotalDifference {
  /** Path as in the invoice: `totals.payable`, `lines[0].netAmount`, `vatGroups[1].tax`. */
  readonly field: string;
  /** Machine format with two decimals. */
  readonly printed: string;
  readonly computed: string;
}

export interface IncomingTotalsCheck {
  readonly differences: readonly IncomingTotalDifference[];
  readonly unchecked: readonly string[];
}

/** An amount of the document in cents: trailing zeros beyond the second decimal do not count. Null if not exact. */
export function incomingCents(value: string | null): Cents | null {
  if (value === null) return null;
  const trimmed = value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
  const parsed = parseCents(trimmed);
  return parsed.ok ? parsed.value : null;
}

const strip = (value: string): string =>
  value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;

const PRICE_ONE = 10n ** BigInt(PRICE_SCALE);

/** Sum of the adjustments of one direction, or null when an amount cannot be read exactly. */
function adjustmentSum(list: readonly IncomingAdjustment[], charge: boolean): Cents | null {
  let total = ZERO_CENTS;
  for (const a of list) {
    if (a.charge !== charge) continue;
    const amount = incomingCents(a.amount);
    if (amount === null) return null;
    total = addCents(total, amount);
  }
  return total;
}

/** quantity x price / base quantity, rounded once, minus line allowances plus line charges. */
function lineNet(line: IncomingLine): Cents | null {
  if (line.quantity === null || line.unitPrice === null) return null;
  const quantity = parseQuantity(strip(line.quantity));
  const price = parsePrice(strip(line.unitPrice));
  const base = line.baseQuantity === null ? null : parseQuantity(strip(line.baseQuantity));
  if (!quantity.ok || !price.ok || (base !== null && !base.ok)) return null;
  const baseUnits = base === null ? PRICE_ONE : base.value;
  if (baseUnits <= 0n) return null;
  // quantity (10^4) x price (10^4) = 10^8; cents are 10^2; the base quantity is scaled by 10^4.
  const gross = divRoundHalfAwayFromZero(quantity.value * price.value, baseUnits * 100n);
  const allowances = adjustmentSum(line.adjustments, false);
  const charges = adjustmentSum(line.adjustments, true);
  if (allowances === null || charges === null || !Number.isSafeInteger(Number(gross))) return null;
  return addCents(subCents(cents(Number(gross)), allowances), charges);
}

const groupKey = (category: string | null, rate: string | null): string =>
  `${category ?? ''}|${rate === null || category === 'O' ? '' : strip(rate)}`;

export function checkIncomingTotals(invoice: IncomingInvoice): IncomingTotalsCheck {
  const differences: IncomingTotalDifference[] = [];
  const unchecked: string[] = [];
  const compare = (field: string, printed: string | null, computed: Cents | null): void => {
    const value = incomingCents(printed);
    if (value === null || computed === null) {
      // An absent optional total that would be zero needs no word.
      if (printed !== null || (computed !== null && computed !== 0)) unchecked.push(field);
      return;
    }
    if (value !== computed) {
      differences.push({ field, printed: formatCents(value), computed: formatCents(computed) });
    }
  };
  /** Null as soon as one term is unknown. */
  const sum = (values: readonly (Cents | null)[]): Cents | null =>
    values.reduce<Cents | null>(
      (total, v) => (total === null || v === null ? null : addCents(total, v)),
      ZERO_CENTS,
    );
  const optional = (value: string | null): Cents | null =>
    value === null ? ZERO_CENTS : incomingCents(value);

  invoice.lines.forEach((line, i) => {
    compare(`lines[${String(i)}].netAmount`, line.netAmount, lineNet(line));
  });

  const t = invoice.totals;
  const printedNets = invoice.lines.map((l) => incomingCents(l.netAmount));
  compare('totals.lineTotal', t.lineTotal, invoice.lines.length === 0 ? null : sum(printedNets));
  compare('totals.allowanceTotal', t.allowanceTotal, adjustmentSum(invoice.adjustments, false));
  compare('totals.chargeTotal', t.chargeTotal, adjustmentSum(invoice.adjustments, true));

  const lineTotal = incomingCents(t.lineTotal);
  const allowance = optional(t.allowanceTotal);
  const charge = optional(t.chargeTotal);
  compare(
    'totals.taxExclusive',
    t.taxExclusive,
    lineTotal === null || allowance === null || charge === null
      ? null
      : addCents(subCents(lineTotal, allowance), charge),
  );

  invoice.vatGroups.forEach((group, i) => {
    const key = groupKey(group.category, group.rate);
    const members: (Cents | null)[] = invoice.lines
      .filter((l) => groupKey(l.category, l.rate) === key)
      .map((l) => incomingCents(l.netAmount));
    for (const a of invoice.adjustments) {
      if (groupKey(a.category, a.rate) !== key) continue;
      const amount = incomingCents(a.amount);
      members.push(amount === null ? null : a.charge ? amount : cents(0 - amount));
    }
    compare(
      `vatGroups[${String(i)}].taxable`,
      group.taxable,
      invoice.lines.length === 0 ? null : sum(members),
    );
    const taxable = incomingCents(group.taxable);
    const rate = parseVatRate(strip(group.rate ?? '0'));
    compare(
      `vatGroups[${String(i)}].tax`,
      group.tax,
      taxable === null || !rate.ok ? null : vatAmountCents(taxable, rate.value),
    );
  });

  compare(
    'totals.taxTotal',
    t.taxTotal,
    invoice.vatGroups.length === 0 ? null : sum(invoice.vatGroups.map((g) => incomingCents(g.tax))),
  );
  const exclusive = incomingCents(t.taxExclusive);
  const tax = optional(t.taxTotal);
  compare(
    'totals.taxInclusive',
    t.taxInclusive,
    exclusive === null || tax === null ? null : addCents(exclusive, tax),
  );
  const inclusive = incomingCents(t.taxInclusive);
  const prepaid = optional(t.prepaid);
  const rounding = optional(t.rounding);
  compare(
    'totals.payable',
    t.payable,
    inclusive === null || prepaid === null || rounding === null
      ? null
      : addCents(subCents(inclusive, prepaid), rounding),
  );
  return { differences, unchecked };
}

// "#SKONTO#TAGE=14#PROZENT=2.00#" and the optional "BASISBETRAG=100.00#" (XRechnung, BR-DE-18). Only this exact
// machine form is read; prose is left to the reader of the invoice.
const SKONTO =
  /#SKONTO#TAGE=(\d{1,4})#PROZENT=(\d{1,3}\.\d{2})#(?:BASISBETRAG=(-?\d{1,15}\.\d{2})#)?/g;

export function parseSkontoTerms(paymentTerms: string | null): IncomingSkonto[] {
  if (paymentTerms === null) return [];
  const out: IncomingSkonto[] = [];
  for (const match of paymentTerms.matchAll(SKONTO)) {
    const days = Number(match[1]);
    const percent = match[2] ?? '';
    const parsed = parseScaledDecimal(percent, 2, false);
    if (days > 3650 || !parsed.ok || parsed.value <= 0n || parsed.value >= 10_000n) continue;
    out.push({ days, percent, base: match[3] ?? null });
    if (out.length === 10) break;
  }
  return out;
}
