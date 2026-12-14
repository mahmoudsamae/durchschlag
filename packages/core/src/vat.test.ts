import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { type VatRate } from './decimal.js';
import { cents } from './money.js';
import { isRateAllowed, VAT_CATEGORIES, VAT_CATEGORY_CODES, vatAmountCents } from './vat.js';

const rate = (units: number) => BigInt(units) as VatRate;

describe('VAT categories', () => {
  it('lists exactly the seven supported categories', () => {
    expect([...VAT_CATEGORY_CODES]).toEqual(['S', 'Z', 'E', 'AE', 'K', 'G', 'O']);
  });

  it('maps each category to its official rule prefix', () => {
    // BR-S-*, BR-Z-*, BR-E-*, BR-AE-*, BR-IC-* (intra-community supply, code K), BR-G-*, BR-O-*
    expect(VAT_CATEGORIES.S.rulePrefix).toBe('BR-S');
    expect(VAT_CATEGORIES.Z.rulePrefix).toBe('BR-Z');
    expect(VAT_CATEGORIES.E.rulePrefix).toBe('BR-E');
    expect(VAT_CATEGORIES.AE.rulePrefix).toBe('BR-AE');
    expect(VAT_CATEGORIES.K.rulePrefix).toBe('BR-IC');
    expect(VAT_CATEGORIES.G.rulePrefix).toBe('BR-G');
    expect(VAT_CATEGORIES.O.rulePrefix).toBe('BR-O');
  });

  it('has a German and an English name for every category', () => {
    for (const code of VAT_CATEGORY_CODES) {
      expect(VAT_CATEGORIES[code].name.de.length).toBeGreaterThan(0);
      expect(VAT_CATEGORIES[code].name.en.length).toBeGreaterThan(0);
    }
  });

  it('requires an exemption reason exactly for E, AE, K, G, O (BR-E-10, BR-AE-10, BR-IC-10, BR-G-10, BR-O-10)', () => {
    expect(
      VAT_CATEGORY_CODES.filter((c) => VAT_CATEGORIES[c].exemptionReason === 'required'),
    ).toEqual(['E', 'AE', 'K', 'G', 'O']);
    // BR-S-10 and BR-Z-10: shall not have an exemption reason
    expect(VAT_CATEGORIES.S.exemptionReason).toBe('forbidden');
    expect(VAT_CATEGORIES.Z.exemptionReason).toBe('forbidden');
  });

  it('allows several breakdowns only for category S (others: exactly one, BR-Z-01, BR-E-01, ...)', () => {
    expect(VAT_CATEGORY_CODES.filter((c) => VAT_CATEGORIES[c].breakdown === 'one-or-more')).toEqual(
      ['S'],
    );
  });
});

describe('rate rules per category', () => {
  it('S: greater than zero (BR-S-05, BR-S-06, BR-S-07)', () => {
    expect(isRateAllowed('S', rate(1900))).toBe(true);
    expect(isRateAllowed('S', rate(1))).toBe(true);
    expect(isRateAllowed('S', rate(0))).toBe(false);
    expect(isRateAllowed('S', undefined)).toBe(false);
  });

  it.each(['Z', 'E', 'AE', 'K', 'G'] as const)(
    '%s: exactly zero (BR-X-05, BR-X-06, BR-X-07)',
    (code) => {
      expect(isRateAllowed(code, rate(0))).toBe(true);
      expect(isRateAllowed(code, rate(700))).toBe(false);
      expect(isRateAllowed(code, undefined)).toBe(false);
    },
  );

  it('O: no rate at all (BR-O-05, BR-O-06, BR-O-07)', () => {
    expect(isRateAllowed('O', undefined)).toBe(true);
    expect(isRateAllowed('O', rate(0))).toBe(false);
    expect(isRateAllowed('O', rate(1900))).toBe(false);
  });
});

describe('vatAmountCents = taxable x rate / 100, rounded once, ties away from zero (BR-CO-17)', () => {
  it.each([
    [14500, 700, 1015], // 145.00 x 7 % = 10.15
    [8500, 1900, 1615], // 85.00 x 19 % = 16.15
    [1050, 1900, 200], // 10.50 x 19 % = 1.995 -> 2.00
    [1050, 700, 74], // 10.50 x 7 % = 0.735 -> 0.74 (tie goes up in magnitude)
    [-1050, 700, -74],
    [-1050, 1900, -200],
    [0, 1900, 0],
    [1000, 0, 0],
    [1, 1900, 0], // 0.01 x 19 % = 0.0019
    [100, 550, 6], // 1.00 x 5.5 % = 0.055 -> 0.06
    [100, 1075, 11], // 1.00 x 10.75 % = 0.1075 -> 0.11
  ])('taxable %d cents, rate %d (1/100 percent) = %d cents', (taxable, r, expected) => {
    expect(vatAmountCents(cents(taxable), rate(r))).toBe(expected);
  });

  it('is symmetric for credit notes', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1e12 }), fc.integer({ min: 0, max: 10000 }), (t, r) => {
        const pos = vatAmountCents(cents(t), rate(r));
        const neg = vatAmountCents(cents(-t), rate(r));
        expect(neg).toBe(0 - pos);
      }),
    );
  });

  it('is within half a cent of the exact value', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -1e12, max: 1e12 }),
        fc.integer({ min: 0, max: 10000 }),
        (t, r) => {
          const got = vatAmountCents(cents(t), rate(r));
          // exact value in units of 10^-6 EUR: t * r / 100  (t in cents, r in 1/100 %), got is in cents
          const diff = BigInt(got) * 10000n - BigInt(t) * BigInt(r);
          const abs = diff < 0n ? -diff : diff;
          expect(abs * 2n).toBeLessThanOrEqual(10000n);
        },
      ),
    );
  });
});

describe('rounding table for VAT amounts: ties and large values', () => {
  // taxable cents, rate in 1/100 percent, expected tax cents. 10 percent of 5 cents is exactly half a cent.
  it.each([
    [5, 1000, 1], // 0.5 -> 1
    [-5, 1000, -1], // -0.5 -> -1
    [15, 1000, 2], // 1.5 -> 2
    [25, 1000, 3], // 2.5 -> 3 (commercial rounding)
    [-25, 1000, -3],
    [45, 1000, 5],
    [4, 1000, 0], // 0.4 -> 0
    [6, 1000, 1], // 0.6 -> 1
    [1, 5000, 1], // 1 cent at 50 percent = 0.5 -> 1
    [3, 1650, 0], // 0.495 -> 0 (just below the tie)
    [100, 550, 6], // 1.00 at 5.5 percent = 0.055 EUR = 5.5 cents -> 6
    [100, 1075, 11], // 10.75 cents -> 11
    [9000000000000, 1900, 1710000000000], // 90 billion EUR at 19 percent, exact
    [123456789012, 700, 8641975231], // 8,641,975,230.84 cents -> 8,641,975,231
    [-123456789012, 700, -8641975231],
    [9000000000000000, 0, 0],
  ])('%d cents at rate %d = %d cents', (taxable, r, expected) => {
    expect(vatAmountCents(cents(taxable), rate(r))).toBe(expected);
  });
});
