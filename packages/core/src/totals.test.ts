/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into arrays under noUncheckedIndexedAccess; a missing element fails the test anyway */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { type Invoice } from './contracts.js';
import { cents } from './money.js';
import { baseInput, BASE_TOTALS, makeInvoice } from './test-fixtures.js';
import { computeTotals, lineNetAmount } from './totals.js';

describe('lineNetAmount (BT-131)', () => {
  it('is quantity x price for a plain line', () => {
    const invoice = makeInvoice();
    expect(lineNetAmount(invoice.lines[0]!)).toBe(9000); // 20 x 4.50
    expect(lineNetAmount(invoice.lines[1]!)).toBe(6000); // 50 x 1.20
  });

  it('subtracts line allowances and adds line charges (BG-27, BG-28)', () => {
    const invoice = makeInvoice((d) => {
      d.lines[0]!.allowances = [{ amount: 500, reason: 'Rabatt' }];
      d.lines[0]!.charges = [{ amount: 200, reason: 'Verpackung' }];
    });
    expect(lineNetAmount(invoice.lines[0]!)).toBe(8700); // 90.00 - 5.00 + 2.00
  });
});

describe('computeTotals: the reference invoice of spike 01', () => {
  const totals = computeTotals(makeInvoice());

  it('matches the totals calculated by hand', () => {
    expect(totals).toEqual({
      ...BASE_TOTALS,
      vat: BASE_TOTALS.vat.map((b) => ({ ...b })),
    });
  });

  it('lists breakdowns per category and rate, ordered by category then rate', () => {
    expect(totals.vat.map((b) => `${b.category}@${String(b.rate)}`)).toEqual(['S@7', 'S@19']);
  });
});

describe('computeTotals: VAT is rounded once per category and rate, not per line', () => {
  it('three lines of 0.02 EUR at 19 % give 0.01 EUR VAT in total (per line it would be 0)', () => {
    const invoice = makeInvoice((d) => {
      d.allowances = [];
      d.lines = [1, 2, 3].map((n) => ({
        id: String(n),
        name: `Position ${String(n)}`,
        quantity: '1',
        unitCode: 'C62',
        unitPrice: '0.02',
        vat: { category: 'S' as const, rate: '19' },
      }));
    });
    const t = computeTotals(invoice);
    expect(t.vat).toEqual([{ category: 'S', rate: '19', taxable: 6, tax: 1 }]);
    expect(t.taxTotal).toBe(1);
    expect(t.payable).toBe(7);
  });

  it('treats the rates "7" and "7.00" as one breakdown', () => {
    const invoice = makeInvoice((d) => {
      d.lines[1]!.vat = { category: 'S', rate: '7.00' };
    });
    expect(computeTotals(invoice).vat.map((b) => b.rate)).toEqual(['7', '19']);
  });
});

describe('computeTotals: allowances and charges at document level', () => {
  it('reduces the taxable amount of their own category and rate', () => {
    const invoice = makeInvoice((d) => {
      d.allowances = [{ amount: 1000, reason: 'Rabatt', vat: { category: 'S', rate: '19' } }];
      d.charges = [{ amount: 300, reason: 'Fracht', vat: { category: 'S', rate: '7' } }];
    });
    const t = computeTotals(invoice);
    expect(t.allowanceTotal).toBe(1000);
    expect(t.chargeTotal).toBe(300);
    expect(t.taxExclusive).toBe(22800); // 235.00 - 10.00 + 3.00
    expect(t.vat).toEqual([
      { category: 'S', rate: '7', taxable: 15300, tax: 1071 }, // 153.00 x 7 %
      { category: 'S', rate: '19', taxable: 7500, tax: 1425 }, // 75.00 x 19 %
    ]);
  });
});

describe('computeTotals: other categories', () => {
  it('reverse charge: zero rate, zero tax, exemption reason carried into the breakdown', () => {
    const invoice = makeInvoice((d) => {
      d.allowances = [];
      d.lines = [
        {
          id: '1',
          name: 'Bauleistung',
          quantity: '1',
          unitCode: 'C62',
          unitPrice: '1000',
          vat: { category: 'AE', rate: '0' },
        },
      ];
      d.exemptions = [{ category: 'AE', code: 'vatex-eu-ae', text: 'Reverse charge' }];
    });
    const t = computeTotals(invoice);
    expect(t.vat).toEqual([
      {
        category: 'AE',
        rate: '0',
        taxable: 100000,
        tax: 0,
        exemptionReasonCode: 'vatex-eu-ae',
        exemptionReason: 'Reverse charge',
      },
    ]);
    expect(t.taxTotal).toBe(0);
    expect(t.payable).toBe(100000);
  });

  it('not subject to VAT: the breakdown has no rate', () => {
    const invoice = makeInvoice((d) => {
      d.allowances = [];
      d.lines = [
        {
          id: '1',
          name: 'Durchlaufender Posten',
          quantity: '2',
          unitCode: 'C62',
          unitPrice: '10',
          vat: { category: 'O' },
        },
      ];
    });
    const t = computeTotals(invoice);
    expect(t.vat).toHaveLength(1);
    expect(t.vat[0]).toEqual({ category: 'O', taxable: 2000, tax: 0 });
  });

  it('orders categories S, Z, E, AE, K, G, O', () => {
    const invoice = makeInvoice((d) => {
      d.allowances = [];
      const make = (id: string, category: 'S' | 'Z' | 'E' | 'O', rate?: string) => ({
        id,
        name: id,
        quantity: '1',
        unitCode: 'C62',
        unitPrice: '1',
        vat: rate === undefined ? { category } : { category, rate },
      });
      d.lines = [make('o', 'O'), make('e', 'E', '0'), make('z', 'Z', '0'), make('s', 'S', '19')];
    });
    expect(computeTotals(invoice).vat.map((b) => b.category)).toEqual(['S', 'Z', 'E', 'O']);
  });
});

describe('computeTotals: prepaid amount and rounding amount (BT-113, BT-114)', () => {
  it('payable = gross - prepaid + rounding amount (BR-CO-16)', () => {
    const invoice = makeInvoice((d) => {
      d.prepaid = 10000;
      d.roundingAmount = -30;
    });
    const t = computeTotals(invoice);
    expect(t.taxInclusive).toBe(25630);
    expect(t.prepaid).toBe(10000);
    expect(t.roundingAmount).toBe(-30);
    expect(t.payable).toBe(15600);
  });
});

describe('computeTotals: credit notes with negative amounts', () => {
  it('rounds negative VAT away from zero, exactly mirroring the positive invoice', () => {
    const positive = makeInvoice((d) => {
      d.allowances = [];
      d.lines = [
        {
          id: '1',
          name: 'A',
          quantity: '1',
          unitCode: 'C62',
          unitPrice: '10.50',
          vat: { category: 'S', rate: '7' },
        },
      ];
    });
    const negative = makeInvoice((d) => {
      d.documentType = '381';
      d.allowances = [];
      d.lines = [
        {
          id: '1',
          name: 'A',
          quantity: '-1',
          unitCode: 'C62',
          unitPrice: '10.50',
          vat: { category: 'S', rate: '7' },
        },
      ];
    });
    const p = computeTotals(positive);
    const n = computeTotals(negative);
    expect(p.vat[0]?.tax).toBe(74); // 0.735 -> 0.74
    expect(n.vat[0]?.tax).toBe(-74); // -0.735 -> -0.74 (a rounding of x + 0.5 would give -0.73)
    expect(n.payable).toBe(0 - p.payable);
  });
});

describe('computeTotals: guards', () => {
  it('throws RangeError when an amount does not fit into safe integer cents', () => {
    const huge = makeInvoice((d) => {
      d.lines = [
        {
          id: '1',
          name: 'x',
          quantity: '999999999999',
          unitCode: 'C62',
          unitPrice: '999999999999',
          vat: { category: 'S', rate: '19' },
        },
      ];
    });
    expect(() => computeTotals(huge)).toThrow(RangeError);
  });

  it('does not change its input', () => {
    const invoice = makeInvoice();
    const before = JSON.stringify(invoice);
    computeTotals(invoice);
    expect(JSON.stringify(invoice)).toBe(before);
  });
});

// A generator of valid invoices: 1 to 6 lines, 7 or 19 or 0 percent, optional adjustments and prepaid amount.
const lineArb = fc.record({
  quantity: fc.integer({ min: -5000, max: 50000 }).map((n) => (n / 100).toFixed(2)),
  unitPrice: fc.integer({ min: 0, max: 5_000_000 }).map((n) => (n / 10000).toFixed(4)),
  rate: fc.constantFrom('7', '19', '5.5'),
});

const invoiceArb: fc.Arbitrary<Invoice> = fc
  .record({
    lines: fc.array(lineArb, { minLength: 1, maxLength: 6 }),
    allowances: fc.array(
      fc.record({
        amount: fc.integer({ min: 0, max: 100000 }),
        rate: fc.constantFrom('7', '19', '5.5'),
      }),
      { maxLength: 3 },
    ),
    charges: fc.array(
      fc.record({
        amount: fc.integer({ min: 0, max: 100000 }),
        rate: fc.constantFrom('7', '19', '5.5'),
      }),
      { maxLength: 3 },
    ),
    prepaid: fc.integer({ min: 0, max: 100000 }),
    rounding: fc.integer({ min: -50, max: 50 }),
  })
  .map((g) =>
    makeInvoice((d) => {
      d.lines = g.lines.map((l, i) => ({
        id: String(i + 1),
        name: `Position ${String(i + 1)}`,
        quantity: l.quantity,
        unitCode: 'C62',
        unitPrice: l.unitPrice,
        vat: { category: 'S' as const, rate: l.rate },
      }));
      d.allowances = g.allowances.map((a) => ({
        amount: a.amount,
        reason: 'Rabatt',
        vat: { category: 'S' as const, rate: a.rate },
      }));
      d.charges = g.charges.map((a) => ({
        amount: a.amount,
        reason: 'Fracht',
        vat: { category: 'S' as const, rate: a.rate },
      }));
      d.prepaid = g.prepaid;
      d.roundingAmount = g.rounding;
    }),
  );

describe('computeTotals: reconciliation properties (the numeric business rules)', () => {
  it('BR-CO-10 .. BR-CO-16 hold for every valid invoice', () => {
    fc.assert(
      fc.property(invoiceArb, (invoice) => {
        const t = computeTotals(invoice);
        const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
        // BR-CO-10: BT-106 = sum of BT-131
        expect(t.lineTotal).toBe(sum(invoice.lines.map(lineNetAmount)));
        // BR-CO-11, BR-CO-12
        expect(t.allowanceTotal).toBe(sum(invoice.allowances.map((a) => a.amount)));
        expect(t.chargeTotal).toBe(sum(invoice.charges.map((a) => a.amount)));
        // BR-CO-13
        expect(t.taxExclusive).toBe(t.lineTotal - t.allowanceTotal + t.chargeTotal);
        // BR-CO-14
        expect(t.taxTotal).toBe(sum(t.vat.map((b) => b.tax)));
        // BR-CO-15
        expect(t.taxInclusive).toBe(t.taxExclusive + t.taxTotal);
        // BR-CO-16
        expect(t.payable).toBe(t.taxInclusive - t.prepaid + t.roundingAmount);
      }),
      { numRuns: 300 },
    );
  });

  it('the taxable amounts of all breakdowns add up to the net total', () => {
    fc.assert(
      fc.property(invoiceArb, (invoice) => {
        const t = computeTotals(invoice);
        expect(t.vat.reduce((a, b) => a + b.taxable, 0)).toBe(t.taxExclusive);
      }),
      { numRuns: 300 },
    );
  });

  it('has exactly one breakdown per distinct rate', () => {
    fc.assert(
      fc.property(invoiceArb, (invoice) => {
        const t = computeTotals(invoice);
        const rates = t.vat.map((b) => b.rate);
        expect(new Set(rates).size).toBe(rates.length);
      }),
      { numRuns: 300 },
    );
  });

  it('reference fixture still has its cents as plain numbers', () => {
    expect(computeTotals(makeInvoice()).payable).toBe(cents(25630));
    expect(baseInput.lines).toHaveLength(3);
  });
});
