import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  divRoundHalfAwayFromZero,
  formatPrice,
  formatQuantity,
  formatVatRate,
  parsePrice,
  parseQuantity,
  parseVatRate,
} from './decimal.js';

describe('divRoundHalfAwayFromZero', () => {
  it.each([
    [5n, 10n, 1n], // 0.5 -> 1
    [4n, 10n, 0n],
    [14n, 10n, 1n],
    [15n, 10n, 2n], // 1.5 -> 2
    [25n, 10n, 3n], // 2.5 -> 3 (not banker's rounding)
    [-4n, 10n, 0n],
    [-5n, 10n, -1n], // -0.5 -> -1 (away from zero)
    [-15n, 10n, -2n],
    [-25n, 10n, -3n],
    [0n, 7n, 0n],
    [7n, 7n, 1n],
  ])('%s / %s rounds to %s', (n, d, expected) => {
    expect(divRoundHalfAwayFromZero(n, d)).toBe(expected);
  });

  it('rejects a zero or negative denominator', () => {
    expect(() => divRoundHalfAwayFromZero(1n, 0n)).toThrow(RangeError);
    expect(() => divRoundHalfAwayFromZero(1n, -2n)).toThrow(RangeError);
  });

  it('is symmetric: rounding the negative equals the negative of the rounding', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 10n ** 18n }),
        fc.bigInt({ min: 1n, max: 10n ** 9n }),
        (n, d) => {
          expect(divRoundHalfAwayFromZero(-n, d)).toBe(-divRoundHalfAwayFromZero(n, d));
        },
      ),
    );
  });

  it('is never more than half a unit away from the exact quotient', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -(10n ** 18n), max: 10n ** 18n }),
        fc.bigInt({ min: 1n, max: 10n ** 9n }),
        (n, d) => {
          const r = divRoundHalfAwayFromZero(n, d);
          const diff = r * d - n;
          expect((diff < 0n ? -diff : diff) * 2n).toBeLessThanOrEqual(d);
        },
      ),
    );
  });
});

describe('parseQuantity (up to 4 decimals, scaled by 10^4)', () => {
  it.each([
    ['20', 200000n],
    ['0.5', 5000n],
    ['1.2345', 12345n],
    ['-3.5', -35000n],
    ['0', 0n],
    ['007', 70000n],
  ])('parses %s', (input, units) => {
    const r = parseQuantity(input);
    expect(r).toEqual({ ok: true, value: units });
  });

  it.each([
    ['1.23456', 'TOO_MANY_DECIMALS'],
    ['1e3', 'INVALID_FORMAT'],
    [' 1', 'INVALID_FORMAT'],
    ['1 ', 'INVALID_FORMAT'],
    ['1,5', 'INVALID_FORMAT'],
    ['', 'INVALID_FORMAT'],
    ['.5', 'INVALID_FORMAT'],
    ['5.', 'INVALID_FORMAT'],
    ['+1', 'INVALID_FORMAT'],
    ['--1', 'INVALID_FORMAT'],
    ['0x10', 'INVALID_FORMAT'],
    ['NaN', 'INVALID_FORMAT'],
    ['1'.repeat(20), 'OUT_OF_RANGE'],
  ])('rejects %j with %s', (input, code) => {
    const r = parseQuantity(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe(code);
  });

  it('formats back without trailing zeros', () => {
    const r = parseQuantity('1.5000');
    expect(r.ok && formatQuantity(r.value)).toBe('1.5');
    const s = parseQuantity('20.0');
    expect(s.ok && formatQuantity(s.value)).toBe('20');
    const n = parseQuantity('-0.0500');
    expect(n.ok && formatQuantity(n.value)).toBe('-0.05');
  });

  it('round-trips every 4-decimal value exactly', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: -(10n ** 15n), max: 10n ** 15n }), (units) => {
        const text = formatQuantity(units as never);
        const parsed = parseQuantity(text);
        expect(parsed).toEqual({ ok: true, value: units });
      }),
    );
  });
});

describe('parsePrice (up to 4 decimals, scaled by 10^4)', () => {
  it('parses a price with 4 decimals', () => {
    expect(parsePrice('4.5')).toEqual({ ok: true, value: 45000n });
    expect(parsePrice('0.0001')).toEqual({ ok: true, value: 1n });
    const r = parsePrice('12.3456');
    expect(r.ok && formatPrice(r.value)).toBe('12.3456');
  });

  it('rejects more than 4 decimals', () => {
    const r = parsePrice('0.00001');
    expect(r.ok).toBe(false);
  });
});

describe('parseVatRate (percent, up to 2 decimals, scaled by 10^2, not negative)', () => {
  it.each([
    ['19', 1900n],
    ['7', 700n],
    ['0', 0n],
    ['5.5', 550n],
    ['10.75', 1075n],
  ])('parses %s', (input, units) => {
    expect(parseVatRate(input)).toEqual({ ok: true, value: units });
  });

  it.each([
    ['-1', 'NEGATIVE_NOT_ALLOWED'],
    ['19.999', 'TOO_MANY_DECIMALS'],
    ['abc', 'INVALID_FORMAT'],
  ])('rejects %j with %s', (input, code) => {
    const r = parseVatRate(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe(code);
  });

  it('formats back', () => {
    const r = parseVatRate('19.00');
    expect(r.ok && formatVatRate(r.value)).toBe('19');
    const s = parseVatRate('5.50');
    expect(s.ok && formatVatRate(s.value)).toBe('5.5');
  });
});
