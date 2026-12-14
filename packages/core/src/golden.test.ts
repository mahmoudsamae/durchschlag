/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into arrays under noUncheckedIndexedAccess; a missing element fails the test anyway */
import { describe, expect, it } from 'vitest';

import { checkTotals, runChecks } from './checks.js';
import { cents, formatCents } from './money.js';
import { makeInvoice } from './test-fixtures.js';
import { computeTotals, lineNetAmount } from './totals.js';

// GOLDEN TEST: the numbers below are COPIED (not imported, spikes/ is read-only evidence) from what the official
// KoSIT validator accepted in spike 01:
//   spikes/01-einvoice-pipeline/samples/en16931-cii.xml   sha256 b84745c1e82d04cdcab2f40eb14a517f6016faee44dc66b62c4af063958ea133
//   spikes/01-einvoice-pipeline/samples/results.json      sha256 7082e680ca08f54219fd4bf1255db15d723c808b748de2777ec936915a35e24a
// results.json: positive.kositEn16931 and positive.kositXrechnung both HTTP 200, accepted, 0 findings, 5 of 5 runs.
// The strings are the amounts exactly as they appear in the XML KoSIT accepted.

const XML = {
  lineTotalAmount: ['90.00', '60.00', '85.00'], // BT-131 of the three lines
  chargeIndicatorFalseActualAmount: '5.00', // document allowance, BT-92
  vat: [
    { rate: '7', basisAmount: '145.00', calculatedAmount: '10.15' },
    { rate: '19', basisAmount: '85.00', calculatedAmount: '16.15' },
  ],
  summation: {
    lineTotalAmount: '235.00', // BT-106
    allowanceTotalAmount: '5.00', // BT-107
    taxBasisTotalAmount: '230.00', // BT-109
    taxTotalAmount: '26.30', // BT-110
    grandTotalAmount: '256.30', // BT-112
    duePayableAmount: '256.30', // BT-115
  },
} as const;

describe('golden: the spike 01 invoice reproduces exactly what KoSIT accepted', () => {
  const invoice = makeInvoice();
  const totals = computeTotals(invoice);

  it('line net amounts (BT-131)', () => {
    expect(invoice.lines.map((l) => formatCents(lineNetAmount(l)))).toEqual(XML.lineTotalAmount);
  });

  it('document totals BT-106 to BT-115', () => {
    expect(formatCents(totals.lineTotal)).toBe(XML.summation.lineTotalAmount);
    expect(formatCents(totals.allowanceTotal)).toBe(XML.summation.allowanceTotalAmount);
    expect(formatCents(totals.taxExclusive)).toBe(XML.summation.taxBasisTotalAmount);
    expect(formatCents(totals.taxTotal)).toBe(XML.summation.taxTotalAmount);
    expect(formatCents(totals.taxInclusive)).toBe(XML.summation.grandTotalAmount);
    expect(formatCents(totals.payable)).toBe(XML.summation.duePayableAmount);
    expect(formatCents(invoice.allowances[0]!.amount)).toBe(XML.chargeIndicatorFalseActualAmount);
  });

  it('VAT breakdown per category and rate (BT-116, BT-117, BT-119)', () => {
    expect(
      totals.vat.map((b) => ({
        rate: b.rate,
        basisAmount: formatCents(b.taxable),
        calculatedAmount: formatCents(b.tax),
      })),
    ).toEqual(XML.vat);
  });

  it('is accepted by every core check, as KoSIT accepted it (0 findings)', () => {
    expect(runChecks(invoice, totals)).toEqual([]);
  });

  it('the broken invoice of the spike (BT-112 and BT-115 = 257.30) is reported as BR-CO-15, as KoSIT did', () => {
    const broken = {
      ...totals,
      taxInclusive: cents(25730),
      payable: cents(25730),
    };
    expect(checkTotals(invoice, broken).map((f) => f.ruleId)).toEqual(['BR-CO-15']);
  });
});
