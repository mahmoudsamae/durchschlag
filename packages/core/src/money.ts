import {
  type DecimalError,
  divRoundHalfAwayFromZero,
  formatFixedDecimal,
  parseScaledDecimal,
  type Quantity,
  type UnitPrice,
} from './decimal.js';
import { err, ok, type Result } from './result.js';

/** Money as integer cents (EUR). A safe integer, never a float. See ADR-0007. */
export type Cents = number & { readonly __brand: 'Cents' };

/** Throws RangeError unless `n` is a safe integer. Normalizes -0 to 0. */
export function cents(n: number): Cents {
  if (!Number.isSafeInteger(n))
    throw new RangeError(`not a safe integer amount in cents: ${String(n)}`);
  return (n === 0 ? 0 : n) as Cents;
}

export const ZERO_CENTS: Cents = cents(0);

/** Parses "12.34", "12.3", "12", "-0.05" (at most 2 decimals). */
export function parseCents(input: string): Result<Cents, DecimalError> {
  const r = parseScaledDecimal(input, 2, true);
  if (!r.ok) return r;
  const n = Number(r.value);
  if (!Number.isSafeInteger(n)) return err({ code: 'OUT_OF_RANGE', input });
  return ok(cents(n));
}

/** Machine format with exactly two decimals and a dot: "1234.56". Used in XML and APIs. */
export function formatCents(value: Cents): string {
  return formatFixedDecimal(BigInt(value), 2);
}

/** Non-breaking space (U+00A0), written as a code point so that no editor can turn it into a plain space. */
const NBSP = String.fromCharCode(0xa0);

/** Display format for German users: "1.234,56 €" (non-breaking space before the euro sign). */
export function formatCentsDe(value: Cents): string {
  const negative = value < 0;
  const abs = Math.abs(value);
  const euros = Math.floor(abs / 100).toString();
  const rest = String(abs % 100).padStart(2, '0');
  const grouped = euros.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${negative ? '-' : ''}${grouped},${rest}${NBSP}€`;
}

export const addCents = (a: Cents, b: Cents): Cents => cents(a + b);
export const subCents = (a: Cents, b: Cents): Cents => cents(a - b);
export const negateCents = (a: Cents): Cents => cents(0 - a);

export function sumCents(values: readonly Cents[]): Cents {
  let total = ZERO_CENTS;
  for (const v of values) total = addCents(total, v);
  return total;
}

/**
 * Invoice line net amount (BT-131) before line allowances and charges:
 * quantity x unit price, exact, rounded once to cents, ties away from zero.
 * quantity (x10^4) times price (x10^4) is scaled by 10^8; cents are 10^2, so divide by 10^6.
 */
export function lineNetCents(quantity: Quantity, unitPrice: UnitPrice): Cents {
  return cents(Number(divRoundHalfAwayFromZero(quantity * unitPrice, 1_000_000n)));
}
