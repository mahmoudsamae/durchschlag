import { err, ok, type Result } from './result.js';

// Exact decimals as scaled BigInt: value = units / 10^scale. Never a JavaScript float. See ADR-0007.

export const QUANTITY_SCALE = 4;
export const PRICE_SCALE = 4;
export const VAT_RATE_SCALE = 2;

/** Quantity (BT-129), up to 4 decimals, scaled by 10^4. */
export type Quantity = bigint & { readonly __brand: 'Quantity' };
/** Item net price (BT-146), up to 4 decimals, scaled by 10^4. */
export type UnitPrice = bigint & { readonly __brand: 'UnitPrice' };
/** VAT rate in percent (BT-119, BT-152), up to 2 decimals, scaled by 10^2, never negative. */
export type VatRate = bigint & { readonly __brand: 'VatRate' };

/** A VAT rate of 0 %. */
export const ZERO_VAT_RATE = 0n as VatRate;

export type DecimalErrorCode =
  'INVALID_FORMAT' | 'TOO_MANY_DECIMALS' | 'NEGATIVE_NOT_ALLOWED' | 'OUT_OF_RANGE';

export interface DecimalError {
  readonly code: DecimalErrorCode;
  readonly input: string;
}

/** More integer digits than this is rejected as absurd input, long before any overflow check. */
const MAX_INTEGER_DIGITS = 15;

// Plain ASCII decimal: optional minus, digits, optional dot followed by digits. No exponent, no spaces, no plus sign.
const DECIMAL_PATTERN = /^(-)?(\d+)(?:\.(\d+))?$/;

export function parseScaledDecimal(
  input: string,
  scale: number,
  allowNegative: boolean,
): Result<bigint, DecimalError> {
  const m = DECIMAL_PATTERN.exec(input);
  if (!m) return err({ code: 'INVALID_FORMAT', input });
  const negative = m[1] === '-';
  const integerPart = m[2] ?? '';
  const fraction = m[3] ?? '';
  if (fraction.length > scale) return err({ code: 'TOO_MANY_DECIMALS', input });
  if (negative && !allowNegative) return err({ code: 'NEGATIVE_NOT_ALLOWED', input });
  if (integerPart.replace(/^0+(?=\d)/, '').length > MAX_INTEGER_DIGITS) {
    return err({ code: 'OUT_OF_RANGE', input });
  }
  const units = BigInt(integerPart + fraction.padEnd(scale, '0'));
  return ok(negative ? -units : units);
}

/** Canonical text: decimal point, no trailing zeros ("1.5", "20", "-0.05"). */
export function formatScaledDecimal(units: bigint, scale: number): string {
  return render(units, scale, true);
}

/** Text with exactly `scale` decimals ("12.00"). */
export function formatFixedDecimal(units: bigint, scale: number): string {
  return render(units, scale, false);
}

function render(units: bigint, scale: number, trim: boolean): string {
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(scale + 1, '0');
  const integerPart = digits.slice(0, digits.length - scale);
  let fraction = digits.slice(digits.length - scale);
  if (trim) fraction = fraction.replace(/0+$/, '');
  return `${negative ? '-' : ''}${integerPart}${fraction ? `.${fraction}` : ''}`;
}

/**
 * numerator / denominator, rounded to the nearest integer, ties away from zero
 * (commercial rounding: 0.5 -> 1, -0.5 -> -1, 2.5 -> 3). Exact: BigInt only.
 */
export function divRoundHalfAwayFromZero(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError('denominator must be positive');
  const negative = numerator < 0n;
  const abs = negative ? -numerator : numerator;
  let quotient = abs / denominator;
  if ((abs % denominator) * 2n >= denominator) quotient += 1n;
  return negative ? -quotient : quotient;
}

export const parseQuantity = (input: string): Result<Quantity, DecimalError> =>
  parseScaledDecimal(input, QUANTITY_SCALE, true) as Result<Quantity, DecimalError>;
export const parsePrice = (input: string): Result<UnitPrice, DecimalError> =>
  parseScaledDecimal(input, PRICE_SCALE, true) as Result<UnitPrice, DecimalError>;
export const parseVatRate = (input: string): Result<VatRate, DecimalError> =>
  parseScaledDecimal(input, VAT_RATE_SCALE, false) as Result<VatRate, DecimalError>;

export const formatQuantity = (q: Quantity): string => formatScaledDecimal(q, QUANTITY_SCALE);
export const formatPrice = (p: UnitPrice): string => formatScaledDecimal(p, PRICE_SCALE);
export const formatVatRate = (r: VatRate): string => formatScaledDecimal(r, VAT_RATE_SCALE);
