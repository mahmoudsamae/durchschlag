import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  addCents,
  cents,
  formatCents,
  formatCentsDe,
  lineNetCents,
  negateCents,
  parseCents,
  subCents,
  sumCents,
  ZERO_CENTS,
} from './money.js';
import { parsePrice, parseQuantity } from './decimal.js';

const qty = (s: string) => {
  const r = parseQuantity(s);
  if (!r.ok) throw new Error(`bad quantity ${s}`);
  return r.value;
};
const price = (s: string) => {
  const r = parsePrice(s);
  if (!r.ok) throw new Error(`bad price ${s}`);
  return r.value;
};

describe('cents', () => {
  it('accepts safe integers', () => {
    expect(cents(0)).toBe(0);
    expect(cents(-5)).toBe(-5);
    expect(cents(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, -(2 ** 53)])('rejects %s', (n) => {
    expect(() => cents(n)).toThrow(RangeError);
  });
});

describe('parseCents / formatCents (decimal string with up to 2 decimals)', () => {
  it.each([
    ['12.34', 1234],
    ['12.3', 1230],
    ['12', 1200],
    ['-0.05', -5],
    ['0', 0],
    ['0.00', 0],
  ])('parses %s', (input, expected) => {
    expect(parseCents(input)).toEqual({ ok: true, value: expected });
  });

  it.each([
    ['12.345', 'TOO_MANY_DECIMALS'],
    ['1e2', 'INVALID_FORMAT'],
    ['', 'INVALID_FORMAT'],
    ['1,50', 'INVALID_FORMAT'],
  ])('rejects %j with %s', (input, code) => {
    const r = parseCents(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe(code);
  });

  it('always formats with exactly two decimals', () => {
    expect(formatCents(cents(5))).toBe('0.05');
    expect(formatCents(cents(-5))).toBe('-0.05');
    expect(formatCents(cents(123456))).toBe('1234.56');
    expect(formatCents(cents(0))).toBe('0.00');
    expect(formatCents(cents(1200))).toBe('12.00');
  });

  it('round-trips every safe integer', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -Number.MAX_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER }),
        (n) => {
          expect(parseCents(formatCents(cents(n)))).toEqual({ ok: true, value: n });
        },
      ),
    );
  });
});

describe('formatCentsDe (display helper, de-DE)', () => {
  const nbsp = String.fromCharCode(0xa0);
  it.each([
    [0, `0,00${nbsp}€`],
    [5, `0,05${nbsp}€`],
    [123456, `1.234,56${nbsp}€`],
    [100000000, `1.000.000,00${nbsp}€`],
    [-123456, `-1.234,56${nbsp}€`],
    [99999, `999,99${nbsp}€`],
    [100000, `1.000,00${nbsp}€`],
  ])('formats %d cents', (value, expected) => {
    expect(formatCentsDe(cents(value))).toBe(expected);
  });
});

describe('integer arithmetic', () => {
  it('adds, subtracts and negates', () => {
    expect(addCents(cents(100), cents(250))).toBe(350);
    expect(subCents(cents(100), cents(250))).toBe(-150);
    expect(negateCents(cents(100))).toBe(-100);
    expect(negateCents(ZERO_CENTS)).toBe(0);
    expect(Object.is(negateCents(ZERO_CENTS), -0)).toBe(false);
  });

  it('sums a list and the empty list is zero', () => {
    expect(sumCents([cents(1), cents(2), cents(3)])).toBe(6);
    expect(sumCents([])).toBe(0);
  });

  it('refuses to leave the safe integer range', () => {
    expect(() => addCents(cents(Number.MAX_SAFE_INTEGER), cents(1))).toThrow(RangeError);
    expect(() => subCents(cents(-Number.MAX_SAFE_INTEGER), cents(1))).toThrow(RangeError);
  });

  it('is exact where floats are not (0.1 + 0.2)', () => {
    expect(addCents(cents(10), cents(20))).toBe(30);
  });

  it('add then subtract returns the start value', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -1e12, max: 1e12 }),
        fc.integer({ min: -1e12, max: 1e12 }),
        (a, b) => {
          expect(subCents(addCents(cents(a), cents(b)), cents(b))).toBe(a);
        },
      ),
    );
  });
});

describe('lineNetCents = quantity x unit price, rounded half away from zero', () => {
  it.each([
    ['20', '4.5', 9000], // 90.00
    ['50', '1.2', 6000], // 60.00
    ['1', '85', 8500], // 85.00
    ['3', '0.335', 101], // 1.005 -> 1.01, the tie goes away from zero
  ])('%s x %s = %d cents', (q, p, expected) => {
    expect(lineNetCents(qty(q), price(p))).toBe(expected);
  });

  it('rounds .5 cent up in magnitude for positive and negative lines (credit notes)', () => {
    expect(lineNetCents(qty('1'), price('0.005'))).toBe(1);
    expect(lineNetCents(qty('1'), price('-0.005'))).toBe(-1);
    expect(lineNetCents(qty('-1'), price('0.005'))).toBe(-1);
    expect(lineNetCents(qty('-1'), price('-0.005'))).toBe(1);
    expect(lineNetCents(qty('1'), price('0.0049'))).toBe(0);
    expect(lineNetCents(qty('1'), price('-0.0049'))).toBe(0);
  });

  it('handles 4-decimal quantity and price exactly', () => {
    // 0.3333 x 0.3333 = 0.11108889 -> 0.11
    expect(lineNetCents(qty('0.3333'), price('0.3333'))).toBe(11);
    // 1234.5678 x 9.8765 = 12193.2088767 -> 12193.21
    expect(lineNetCents(qty('1234.5678'), price('9.8765'))).toBe(1219321);
  });

  it('negating the quantity negates the result', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 10n ** 8n }),
        fc.bigInt({ min: 0n, max: 10n ** 8n }),
        (q, p) => {
          const pos = lineNetCents(q as never, p as never);
          const neg = lineNetCents(-q as never, p as never);
          expect(neg).toBe(0 - pos);
        },
      ),
    );
  });

  it('matches exact rational arithmetic', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -(10n ** 9n), max: 10n ** 9n }),
        fc.bigInt({ min: -(10n ** 9n), max: 10n ** 9n }),
        (q, p) => {
          const product = q * p; // scaled by 10^8; cents = product / 10^6
          const abs = product < 0n ? -product : product;
          let expected = abs / 10n ** 6n;
          if ((abs % 10n ** 6n) * 2n >= 10n ** 6n) expected += 1n;
          const signed = product < 0n ? -expected : expected;
          expect(lineNetCents(q as never, p as never)).toBe(Number(signed));
        },
      ),
    );
  });

  it('refuses a line that does not fit into safe integer cents', () => {
    expect(() => lineNetCents(qty('999999999999'), price('999999999999'))).toThrow(RangeError);
  });
});

describe('rounding table for line net amounts: ties, .005 and large values', () => {
  // quantity, unit price, expected cents. A tie is exactly half a cent; it always goes away from zero.
  it.each([
    ['1', '0.005', 1], // 0.005 EUR = half a cent -> 1
    ['1', '-0.005', -1], // -0.005 EUR -> -1, not 0
    ['-1', '0.005', -1],
    ['-1', '-0.005', 1],
    ['1', '0.015', 2], // 1.5 cents -> 2
    ['1', '0.025', 3], // 2.5 cents -> 3: commercial rounding, not banker's rounding (which would give 2)
    ['1', '-0.015', -2],
    ['1', '-0.025', -3],
    ['1', '0.035', 4],
    ['1', '1.005', 101], // 100.5 cents -> 101
    ['1', '-1.005', -101],
    ['1', '0.0049', 0], // just below the tie
    ['1', '-0.0049', 0],
    ['1', '0.0051', 1], // just above the tie
    ['1', '-0.0051', -1],
    ['3', '0.005', 2], // 0.015 EUR = 1.5 cents -> 2
    ['2', '0.005', 1], // 0.01 EUR = exactly 1 cent, no rounding
    ['0.5', '0.01', 1], // 0.005 EUR
    ['0.5', '-0.01', -1],
    ['0', '99999.9999', 0],
    ['1000000', '0.0001', 10000], // 100.00 EUR exactly
    ['123456789', '0.0049', 60493827], // 604,938.2661 EUR = 60,493,826.61 cents -> 60,493,827
    ['-123456789', '0.0049', -60493827],
    ['90071992', '1000000', 9007199200000000], // 90,071,992,000,000.00 EUR: the largest range that still fits
  ])('%s x %s = %d cents', (q, p, expected) => {
    expect(lineNetCents(qty(q), price(p))).toBe(expected);
  });

  it.each([
    ['90071993', '1000000'], // 9,007,199,300,000,000 cents is above Number.MAX_SAFE_INTEGER
    ['99999999', '99999999'],
    ['-90071993', '1000000'],
  ])('refuses %s x %s instead of losing precision', (q, p) => {
    expect(() => lineNetCents(qty(q), price(p))).toThrow(RangeError);
  });
});
