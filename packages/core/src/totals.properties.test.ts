/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into arrays under noUncheckedIndexedAccess; a missing element fails the test anyway */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { type Invoice } from './contracts.js';
import { makeInvoice } from './test-fixtures.js';
import { computeTotals } from './totals.js';

// Property tests over random valid invoices, built from plain data so that the same data can be turned into an
// invoice and into its credit note.

const RATES = ['7', '19', '5.5'] as const;

interface Data {
  lines: { quantity: number; unitPrice: number; rate: string; allowance: number; charge: number }[];
  allowances: { amount: number; rate: (typeof RATES)[number] }[];
  charges: { amount: number; rate: (typeof RATES)[number] }[];
  prepaid: number;
  rounding: number;
}

const rateArb = fc.constantFrom(...RATES);

const dataArb: fc.Arbitrary<Data> = fc.record({
  lines: fc.array(
    fc.record({
      quantity: fc.integer({ min: 0, max: 5_000_000 }), // 4 decimals, up to 500.0000
      unitPrice: fc.integer({ min: 0, max: 50_000_000 }), // 4 decimals, up to 5000.0000
      rate: rateArb,
      allowance: fc.integer({ min: 0, max: 5000 }),
      charge: fc.integer({ min: 0, max: 5000 }),
    }),
    { minLength: 1, maxLength: 6 },
  ),
  allowances: fc.array(fc.record({ amount: fc.integer({ min: 0, max: 100_000 }), rate: rateArb }), {
    maxLength: 3,
  }),
  charges: fc.array(fc.record({ amount: fc.integer({ min: 0, max: 100_000 }), rate: rateArb }), {
    maxLength: 3,
  }),
  prepaid: fc.integer({ min: 0, max: 100_000 }),
  rounding: fc.integer({ min: -50, max: 50 }),
});

/** Decimal text with 4 decimals from an integer scaled by 10^4. A leading minus is added for the credit note. */
const text4 = (scaled: number, negate: boolean): string => {
  const body = `${String(Math.floor(scaled / 10000))}.${String(scaled % 10000).padStart(4, '0')}`;
  return negate && scaled !== 0 ? `-${body}` : body;
};

/** `sign` -1 builds the credit note: every quantity and every amount is negated. */
function build(g: Data, sign: 1 | -1, extraLines: Data['lines'] = []): Invoice {
  const amount = (n: number): number => (sign === 1 ? n : 0 - n);
  return makeInvoice((d) => {
    d.lines = [...g.lines, ...extraLines].map((l, i) => ({
      id: String(i + 1),
      name: `Position ${String(i + 1)}`,
      quantity: text4(l.quantity, sign === -1),
      unitCode: 'C62',
      unitPrice: text4(l.unitPrice, false),
      vat: { category: 'S' as const, rate: l.rate },
      allowances: l.allowance === 0 ? [] : [{ amount: amount(l.allowance), reason: 'Rabatt' }],
      charges: l.charge === 0 ? [] : [{ amount: amount(l.charge), reason: 'Zuschlag' }],
    }));
    d.allowances = g.allowances.map((a) => ({
      amount: amount(a.amount),
      reason: 'Rabatt',
      vat: { category: 'S' as const, rate: a.rate },
    }));
    d.charges = g.charges.map((a) => ({
      amount: amount(a.amount),
      reason: 'Fracht',
      vat: { category: 'S' as const, rate: a.rate },
    }));
    d.prepaid = amount(g.prepaid);
    d.roundingAmount = amount(g.rounding);
  });
}

const MONEY_FIELDS = [
  'lineTotal',
  'allowanceTotal',
  'chargeTotal',
  'taxExclusive',
  'taxTotal',
  'taxInclusive',
  'prepaid',
  'roundingAmount',
  'payable',
] as const;

describe('a credit note with negated lines gives exactly negated totals', () => {
  it('every total and every VAT breakdown is the exact negation, to the cent (property)', () => {
    fc.assert(
      fc.property(dataArb, (g) => {
        const invoice = computeTotals(build(g, 1));
        const creditNote = computeTotals(build(g, -1));
        for (const field of MONEY_FIELDS) {
          expect(creditNote[field], field).toBe(0 - invoice[field]);
        }
        expect(creditNote.vat).toHaveLength(invoice.vat.length);
        invoice.vat.forEach((b, i) => {
          const c = creditNote.vat[i]!;
          expect(c.category).toBe(b.category);
          expect(c.rate).toBe(b.rate);
          expect(c.taxable).toBe(0 - b.taxable);
          expect(c.tax).toBe(0 - b.tax);
        });
      }),
      { numRuns: 500 },
    );
  });

  it('holds for the cases that rounding gets wrong: 0.005 EUR and negative ties', () => {
    const g: Data = {
      lines: [{ quantity: 10000, unitPrice: 50, rate: '19', allowance: 0, charge: 0 }], // 1 x 0.0050
      allowances: [],
      charges: [],
      prepaid: 0,
      rounding: 0,
    };
    const invoice = computeTotals(build(g, 1));
    const creditNote = computeTotals(build(g, -1));
    expect(invoice.lineTotal).toBe(1); // 0.005 EUR -> 1 cent, away from zero
    expect(creditNote.lineTotal).toBe(-1); // -0.005 EUR -> -1 cent, not 0
  });
});

describe('adding a zero line changes nothing', () => {
  it('a line with quantity 0 in an existing category and rate leaves every number identical (property)', () => {
    fc.assert(
      fc.property(dataArb, fc.integer({ min: 0, max: 50_000_000 }), (g, price) => {
        const before = computeTotals(build(g, 1));
        const rate = g.lines[0]!.rate;
        const after = computeTotals(
          build(g, 1, [{ quantity: 0, unitPrice: price, rate, allowance: 0, charge: 0 }]),
        );
        expect(after).toEqual(before);
      }),
      { numRuns: 300 },
    );
  });

  it('a line with price 0 in an existing category and rate leaves every number identical (property)', () => {
    fc.assert(
      fc.property(dataArb, fc.integer({ min: 0, max: 5_000_000 }), (g, quantity) => {
        const before = computeTotals(build(g, 1));
        const rate = g.lines[0]!.rate;
        const after = computeTotals(
          build(g, 1, [{ quantity, unitPrice: 0, rate, allowance: 0, charge: 0 }]),
        );
        expect(after).toEqual(before);
      }),
      { numRuns: 300 },
    );
  });

  it('a zero line with a NEW rate leaves all amounts unchanged and only adds an empty breakdown group', () => {
    fc.assert(
      fc.property(dataArb, (g) => {
        const before = computeTotals(build(g, 1));
        // The generator only uses 7, 19 and 5.5 percent, so 10 percent is new.
        const odd = { quantity: 0, unitPrice: 12345, rate: '10', allowance: 0, charge: 0 };
        const after = computeTotals(build(g, 1, [odd]));
        for (const field of MONEY_FIELDS) expect(after[field], field).toBe(before[field]);
        expect(after.vat.filter((b) => b.rate !== '10')).toEqual(before.vat);
        expect(after.vat.filter((b) => b.rate === '10')).toEqual([
          { category: 'S', rate: '10', taxable: 0, tax: 0 },
        ]);
      }),
      { numRuns: 200 },
    );
  });
});
