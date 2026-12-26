import { describe, expect, it } from 'vitest';

import type { IncomingInvoice, IncomingLine } from './incoming.js';
import { checkIncomingTotals, parseSkontoTerms } from './incoming-checks.js';

const line = (change: Partial<IncomingLine> = {}): IncomingLine => ({
  id: '1',
  name: 'Mehl',
  description: null,
  quantity: '3',
  unitCode: 'KGM',
  unitPrice: '10.00',
  baseQuantity: null,
  adjustments: [],
  netAmount: '30.00',
  category: 'S',
  rate: '7.00',
  ...change,
});

const party = {
  name: 'x',
  vatId: null,
  taxNumber: null,
  street: null,
  postalCode: null,
  city: null,
  country: null,
  email: null,
  phone: null,
  contact: null,
};

const invoice = (change: Partial<IncomingInvoice> = {}): IncomingInvoice => ({
  syntax: 'cii',
  profile: null,
  number: '1',
  typeCode: '380',
  creditNote: false,
  issueDate: '2026-11-01',
  dueDate: null,
  deliveryDate: null,
  currency: 'EUR',
  buyerReference: null,
  orderReference: null,
  seller: party,
  buyer: party,
  payeeName: null,
  lines: [line()],
  adjustments: [],
  vatGroups: [{ category: 'S', rate: '7', taxable: '30.00', tax: '2.10', exemptionReason: null }],
  totals: {
    lineTotal: '30.00',
    allowanceTotal: null,
    chargeTotal: null,
    taxExclusive: '30.00',
    taxTotal: '2.10',
    taxInclusive: '32.10',
    prepaid: null,
    rounding: null,
    payable: '32.10',
  },
  accounts: [],
  paymentMeansCode: null,
  paymentReference: null,
  paymentTerms: null,
  skonto: [],
  notes: [],
  problems: [],
  sources: {},
  ...change,
});

describe('recomputing a received invoice', () => {
  it('agrees with a correct one', () => {
    expect(checkIncomingTotals(invoice())).toEqual({ differences: [], unchecked: [] });
  });

  it('reports one wrong number once, with both values, and changes nothing', () => {
    const wrong = invoice({ totals: { ...invoice().totals, payable: '320.10' } });
    const before = JSON.stringify(wrong);
    expect(checkIncomingTotals(wrong).differences).toEqual([
      { field: 'totals.payable', printed: '320.10', computed: '32.10' },
    ]);
    expect(JSON.stringify(wrong)).toBe(before);
    expect(
      checkIncomingTotals(invoice({ lines: [line({ unitPrice: '11' })] })).differences,
    ).toEqual([{ field: 'lines[0].netAmount', printed: '30.00', computed: '33.00' }]);
  });

  it('handles base quantities, line and document adjustments, and more trailing zeros', () => {
    const result = checkIncomingTotals(
      invoice({
        lines: [
          line({
            quantity: '150.0000',
            unitPrice: '20.000000',
            baseQuantity: '100',
            adjustments: [
              { charge: false, amount: '1.00', reason: null, category: null, rate: null },
            ],
            netAmount: '29.00',
          }),
        ],
        adjustments: [{ charge: true, amount: '1.00', reason: null, category: 'S', rate: '7' }],
        vatGroups: [
          { category: 'S', rate: '7', taxable: '30.0000', tax: '2.10', exemptionReason: null },
        ],
        totals: {
          ...invoice().totals,
          lineTotal: '29.00',
          chargeTotal: '1.00',
          prepaid: '2.00',
          payable: '30.10',
        },
      }),
    );
    expect(result).toEqual({ differences: [], unchecked: [] });
  });

  it('lists what it cannot compute instead of calling it wrong', () => {
    const result = checkIncomingTotals(
      invoice({ lines: [line({ unitPrice: '10.000001', netAmount: '30.00' })] }),
    );
    expect(result.differences).toEqual([]);
    expect(result.unchecked).toEqual(['lines[0].netAmount']);
    expect(
      checkIncomingTotals(invoice({ totals: { ...invoice().totals, payable: null } })).unchecked,
    ).toEqual(['totals.payable']);
  });
});

describe('#SKONTO# entries', () => {
  it('reads each entry, with its base amount when there is one', () => {
    const terms =
      '2 % bei Zahlung binnen 7 Tagen.\n#SKONTO#TAGE=7#PROZENT=2.00#\n#SKONTO#TAGE=14#PROZENT=1.00#BASISBETRAG=100.00#\n';
    expect(parseSkontoTerms(terms)).toEqual([
      { days: 7, percent: '2.00', base: null },
      { days: 14, percent: '1.00', base: '100.00' },
    ]);
  });

  it('reads nothing from prose, nonsense or an impossible percentage', () => {
    for (const terms of [
      null,
      '2% Skonto in 7 Tagen',
      '#SKONTO#TAGE=7#PROZENT=2,00#',
      '#SKONTO#TAGE=7#PROZENT=100.00#',
      '#SKONTO#TAGE=99999#PROZENT=2.00#',
    ]) {
      expect(parseSkontoTerms(terms)).toEqual([]);
    }
  });
});
