/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into arrays under noUncheckedIndexedAccess; a missing element fails the test anyway */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  checkInvoice,
  checkTotals,
  type Finding,
  RULE_IDS,
  type RuleId,
  runChecks,
} from './checks.js';
import { type Invoice, type InvoiceInput, type Totals } from './contracts.js';
import { cents } from './money.js';
import { baseInput, clone, makeInvoice } from './test-fixtures.js';
import { computeTotals } from './totals.js';
import { VAT_CATEGORIES, VAT_CATEGORY_CODES, type VatCategoryCode } from './vat.js';

/** Non-breaking space, as a code point (see money.ts). */
const NBSP = String.fromCharCode(0xa0);

const ids = (findings: readonly Finding[]): string[] => findings.map((f) => f.ruleId);

/** Totals copy that tests may edit. */
const declaredOf = (invoice: Invoice, edit: (t: Totals) => void): Totals => {
  const t = clone<Totals>(computeTotals(invoice));
  edit(t);
  return t;
};

const RATE: Record<VatCategoryCode, string | undefined> = {
  S: '19',
  Z: '0',
  E: '0',
  AE: '0',
  K: '0',
  G: '0',
  O: undefined,
};
const WRONG_RATE: Record<VatCategoryCode, string> = {
  S: '0',
  Z: '7',
  E: '7',
  AE: '7',
  K: '7',
  G: '7',
  O: '19',
};
const vatOf = (category: VatCategoryCode, rate: string | undefined = RATE[category]) =>
  rate === undefined ? { category } : { category, rate };

/** A valid invoice that uses only `category`, with everything its rules demand. */
function validFor(category: VatCategoryCode, mutate?: (d: InvoiceInput) => void): Invoice {
  return makeInvoice((d) => {
    d.lines = [
      {
        id: '1',
        name: 'Leistung',
        quantity: '2',
        unitCode: 'C62',
        unitPrice: '50',
        vat: vatOf(category),
      },
    ];
    d.allowances = [];
    d.charges = [];
    d.exemptions =
      VAT_CATEGORIES[category].exemptionReason === 'required'
        ? [{ category: category as 'E', text: 'Grund' }]
        : [];
    d.delivery = { date: '2026-12-12', country: 'DE' };
    if (category === 'O') {
      // BR-O-02: no VAT identifiers at all. BR-CO-26 still needs another seller identifier.
      delete d.seller.vatId;
      delete d.buyer.vatId;
      d.seller.legalRegistrationId = 'HRB 12345';
    }
    mutate?.(d);
  });
}

describe('valid invoices produce no findings', () => {
  it('the reference invoice of spike 01 (S at 7 % and 19 %, with a document allowance)', () => {
    const invoice = makeInvoice();
    expect(checkInvoice(invoice)).toEqual([]);
    expect(checkTotals(invoice, computeTotals(invoice))).toEqual([]);
    expect(runChecks(invoice)).toEqual([]);
  });

  it.each(VAT_CATEGORY_CODES)('an invoice that uses only category %s', (category) => {
    expect(runChecks(validFor(category))).toEqual([]);
  });

  it('computed totals always pass the totals checks (property)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            q: fc.integer({ min: -9999, max: 99999 }),
            p: fc.integer({ min: 0, max: 999999 }),
            r: fc.constantFrom('7', '19'),
          }),
          {
            minLength: 1,
            maxLength: 5,
          },
        ),
        fc.integer({ min: 0, max: 5000 }),
        (lines, allowance) => {
          const invoice = makeInvoice((d) => {
            d.lines = lines.map((l, i) => ({
              id: String(i + 1),
              name: 'Pos',
              quantity: (l.q / 100).toFixed(2),
              unitCode: 'C62',
              unitPrice: (l.p / 100).toFixed(2),
              vat: { category: 'S' as const, rate: l.r },
            }));
            d.allowances =
              allowance === 0
                ? []
                : [
                    {
                      amount: allowance,
                      reason: 'Rabatt',
                      vat: { category: 'S' as const, rate: '19' },
                    },
                  ];
          });
          expect(checkTotals(invoice, computeTotals(invoice))).toEqual([]);
        },
      ),
      { numRuns: 200 },
    );
  });
});

/** One fixture per rule: an invoice (and optionally declared totals) that violates it. */
type Fixture = () => { invoice: Invoice; declared?: Totals };

const fixtures: Partial<Record<RuleId, Fixture>> = {};

// ---- general business rules (BR-CO-*)
fixtures['BR-CO-09'] = () => ({ invoice: makeInvoice((d) => (d.seller.vatId = '123456789')) });
fixtures['BR-CO-10'] = () => {
  const invoice = makeInvoice();
  return {
    invoice,
    declared: declaredOf(invoice, (t) => (t.lineTotal = cents(t.lineTotal + 100))),
  };
};
fixtures['BR-CO-11'] = () => {
  const invoice = makeInvoice();
  return {
    invoice,
    declared: declaredOf(invoice, (t) => (t.allowanceTotal = cents(t.allowanceTotal + 100))),
  };
};
fixtures['BR-CO-12'] = () => {
  const invoice = makeInvoice();
  return {
    invoice,
    declared: declaredOf(invoice, (t) => (t.chargeTotal = cents(t.chargeTotal + 100))),
  };
};
fixtures['BR-CO-13'] = () => {
  const invoice = makeInvoice();
  return {
    invoice,
    declared: declaredOf(invoice, (t) => (t.taxExclusive = cents(t.taxExclusive + 100))),
  };
};
fixtures['BR-CO-14'] = () => {
  const invoice = makeInvoice();
  return { invoice, declared: declaredOf(invoice, (t) => (t.taxTotal = cents(t.taxTotal + 100))) };
};
fixtures['BR-CO-15'] = () => {
  const invoice = makeInvoice();
  // The exact error of the negative test in spike 01: grand total off by 1.00 EUR.
  return {
    invoice,
    declared: declaredOf(invoice, (t) => (t.taxInclusive = cents(t.taxInclusive + 100))),
  };
};
fixtures['BR-CO-16'] = () => {
  const invoice = makeInvoice();
  return { invoice, declared: declaredOf(invoice, (t) => (t.payable = cents(t.payable + 100))) };
};
fixtures['BR-CO-17'] = () => {
  const invoice = makeInvoice();
  return {
    invoice,
    declared: declaredOf(invoice, (t) => (t.vat[0]!.tax = cents(t.vat[0]!.tax + 1))),
  };
};
fixtures['BR-CO-18'] = () => {
  const invoice = makeInvoice();
  return { invoice, declared: declaredOf(invoice, (t) => (t.vat = [])) };
};
fixtures['BR-CO-19'] = () => ({ invoice: makeInvoice((d) => (d.period = {})) });
fixtures['BR-CO-21'] = () => ({
  invoice: makeInvoice(
    (d) => (d.allowances = [{ amount: 500, vat: { category: 'S', rate: '7' } }]),
  ),
});
fixtures['BR-CO-22'] = () => ({
  invoice: makeInvoice((d) => (d.charges = [{ amount: 500, vat: { category: 'S', rate: '7' } }])),
});
fixtures['BR-CO-23'] = () => ({
  invoice: makeInvoice((d) => (d.lines[0]!.allowances = [{ amount: 100 }])),
});
fixtures['BR-CO-24'] = () => ({
  invoice: makeInvoice((d) => (d.lines[0]!.charges = [{ amount: 100 }])),
});
fixtures['BR-CO-26'] = () => ({ invoice: makeInvoice((d) => delete d.seller.vatId) });

// ---- VAT category rules, generated per category (BR-S-*, BR-Z-*, BR-E-*, BR-AE-*, BR-IC-*, BR-G-*, BR-O-*)
for (const category of VAT_CATEGORY_CODES) {
  const info = VAT_CATEGORIES[category];
  const p = info.rulePrefix;
  const withAdjustments = (d: InvoiceInput) => {
    d.allowances = [{ amount: 100, reason: 'Nachlass', vat: vatOf(category) }];
    d.charges = [{ amount: 100, reason: 'Zuschlag', vat: vatOf(category) }];
  };
  /** Breaks the seller (or, for AE and K, equally possible, the buyer) identification the category demands. */
  const breakParty = (d: InvoiceInput) => {
    if (info.seller === 'no-vat-id') d.seller.vatId = 'DE123456788';
    else {
      delete d.seller.vatId;
      delete d.seller.taxRegistrationId;
    }
  };

  fixtures[`${p}-01` as RuleId] = () => {
    const invoice = validFor(category);
    return { invoice, declared: declaredOf(invoice, (t) => (t.vat = [])) };
  };
  fixtures[`${p}-02` as RuleId] = () => ({ invoice: validFor(category, breakParty) });
  fixtures[`${p}-03` as RuleId] = () => ({
    invoice: validFor(category, (d) => {
      withAdjustments(d);
      breakParty(d);
    }),
  });
  fixtures[`${p}-04` as RuleId] = fixtures[`${p}-03` as RuleId]!;
  fixtures[`${p}-05` as RuleId] = () => ({
    invoice: validFor(category, (d) => (d.lines[0]!.vat = vatOf(category, WRONG_RATE[category]))),
  });
  fixtures[`${p}-06` as RuleId] = () => ({
    invoice: validFor(category, (d) => {
      withAdjustments(d);
      d.allowances![0]!.vat = vatOf(category, WRONG_RATE[category]);
    }),
  });
  fixtures[`${p}-07` as RuleId] = () => ({
    invoice: validFor(category, (d) => {
      withAdjustments(d);
      d.charges![0]!.vat = vatOf(category, WRONG_RATE[category]);
    }),
  });
  fixtures[`${p}-08` as RuleId] = () => {
    const invoice = validFor(category);
    return {
      invoice,
      declared: declaredOf(invoice, (t) => (t.vat[0]!.taxable = cents(t.vat[0]!.taxable + 100))),
    };
  };
  fixtures[`${p}-09` as RuleId] = () => {
    const invoice = validFor(category);
    return {
      invoice,
      declared: declaredOf(invoice, (t) => (t.vat[0]!.tax = cents(t.vat[0]!.tax + 100))),
    };
  };
  fixtures[`${p}-10` as RuleId] = () => {
    const invoice = validFor(category);
    return {
      invoice,
      declared: declaredOf(invoice, (t) => {
        if (info.exemptionReason === 'forbidden') t.vat[0]!.exemptionReason = 'Unzulässig';
        else {
          delete t.vat[0]!.exemptionReason;
          delete t.vat[0]!.exemptionReasonCode;
        }
      }),
    };
  };
}

// ---- rules that exist only for some categories
// ---- XRechnung CIUS rule (XRechnung-CII-validation.xsl): an invoice must carry payment instructions
fixtures['BR-DE-1'] = () => ({
  invoice: makeInvoice((d) => {
    delete d.payment;
  }),
});

fixtures['BR-IC-11'] = () => ({ invoice: validFor('K', (d) => (d.delivery = { country: 'DE' })) });
fixtures['BR-IC-12'] = () => ({
  invoice: validFor('K', (d) => (d.delivery = { date: '2026-12-12' })),
});
const mixedWithO = (mutate: (d: InvoiceInput) => void) => () => ({
  invoice: validFor('O', (d) => {
    d.lines.push({
      id: '2',
      name: 'Ware',
      quantity: '1',
      unitCode: 'C62',
      unitPrice: '10',
      vat: { category: 'S', rate: '19' },
    });
    mutate(d);
  }),
});
fixtures['BR-O-11'] = mixedWithO(() => undefined);
fixtures['BR-O-12'] = mixedWithO(() => undefined);
fixtures['BR-O-13'] = () => ({
  invoice: validFor(
    'O',
    (d) =>
      (d.allowances = [{ amount: 100, reason: 'Nachlass', vat: { category: 'S', rate: '19' } }]),
  ),
});
fixtures['BR-O-14'] = () => ({
  invoice: validFor(
    'O',
    (d) => (d.charges = [{ amount: 100, reason: 'Zuschlag', vat: { category: 'S', rate: '19' } }]),
  ),
});

/** Every rule id, spelled out, so that each rule is cited in the tests. Adding a rule means adding it here. */
const CITED_RULE_IDS = [
  'BR-CO-09',
  'BR-CO-10',
  'BR-CO-11',
  'BR-CO-12',
  'BR-CO-13',
  'BR-CO-14',
  'BR-CO-15',
  'BR-CO-16',
  'BR-CO-17',
  'BR-CO-18',
  'BR-CO-19',
  'BR-CO-21',
  'BR-CO-22',
  'BR-CO-23',
  'BR-CO-24',
  'BR-CO-26',
  'BR-S-01',
  'BR-S-02',
  'BR-S-03',
  'BR-S-04',
  'BR-S-05',
  'BR-S-06',
  'BR-S-07',
  'BR-S-08',
  'BR-S-09',
  'BR-S-10',
  'BR-Z-01',
  'BR-Z-02',
  'BR-Z-03',
  'BR-Z-04',
  'BR-Z-05',
  'BR-Z-06',
  'BR-Z-07',
  'BR-Z-08',
  'BR-Z-09',
  'BR-Z-10',
  'BR-E-01',
  'BR-E-02',
  'BR-E-03',
  'BR-E-04',
  'BR-E-05',
  'BR-E-06',
  'BR-E-07',
  'BR-E-08',
  'BR-E-09',
  'BR-E-10',
  'BR-AE-01',
  'BR-AE-02',
  'BR-AE-03',
  'BR-AE-04',
  'BR-AE-05',
  'BR-AE-06',
  'BR-AE-07',
  'BR-AE-08',
  'BR-AE-09',
  'BR-AE-10',
  'BR-IC-01',
  'BR-IC-02',
  'BR-IC-03',
  'BR-IC-04',
  'BR-IC-05',
  'BR-IC-06',
  'BR-IC-07',
  'BR-IC-08',
  'BR-IC-09',
  'BR-IC-10',
  'BR-G-01',
  'BR-G-02',
  'BR-G-03',
  'BR-G-04',
  'BR-G-05',
  'BR-G-06',
  'BR-G-07',
  'BR-G-08',
  'BR-G-09',
  'BR-G-10',
  'BR-O-01',
  'BR-O-02',
  'BR-O-03',
  'BR-O-04',
  'BR-O-05',
  'BR-O-06',
  'BR-O-07',
  'BR-O-08',
  'BR-O-09',
  'BR-O-10',
  'BR-IC-11',
  'BR-IC-12',
  'BR-O-11',
  'BR-O-12',
  'BR-O-13',
  'BR-O-14',
  'BR-DE-1',
] as const;

describe('every implemented rule has a violating example that reports this rule id', () => {
  it('cites every rule id of the catalogue literally, and nothing else', () => {
    expect([...RULE_IDS].sort()).toEqual([...CITED_RULE_IDS].sort());
  });

  it('covers the whole rule catalogue, and nothing else', () => {
    expect(Object.keys(fixtures).sort()).toEqual([...RULE_IDS].sort());
  });

  it('has 93 rules: 16 general, 7 x 10 category rules, 2 intra-community extras, 4 "not subject" extras, 1 XRechnung rule', () => {
    expect(RULE_IDS).toHaveLength(93);
    expect(new Set(RULE_IDS).size).toBe(93);
  });

  it.each(RULE_IDS.map((id) => [id] as const))('%s', (ruleId) => {
    const { invoice, declared } = fixtures[ruleId]!();
    const findings = runChecks(invoice, declared);
    expect(ids(findings), `expected ${ruleId} among ${ids(findings).join(', ')}`).toContain(ruleId);
    const finding = findings.find((f) => f.ruleId === ruleId)!;
    expect(finding.severity).toBe('error');
    expect(finding.path.length).toBeGreaterThan(0);
    expect(finding.message.de.length).toBeGreaterThan(20);
    expect(finding.message.en.length).toBeGreaterThan(20);
    expect(finding.message.de).not.toBe(finding.message.en);
  });
});

describe('findings', () => {
  it('report the spike 01 negative test (grand total + 1.00 EUR) as BR-CO-15, and BR-CO-16 stays silent', () => {
    const invoice = makeInvoice();
    const declared = declaredOf(invoice, (t) => {
      t.taxInclusive = cents(t.taxInclusive + 100);
      t.payable = cents(t.payable + 100);
    });
    expect(ids(checkTotals(invoice, declared))).toEqual(['BR-CO-15']);
  });

  it('name expected and actual amounts, in German with the euro format and in English', () => {
    const invoice = makeInvoice();
    const declared = declaredOf(invoice, (t) => (t.taxInclusive = cents(257_30)));
    const f = checkTotals(invoice, declared)[0]!;
    expect(f.ruleId).toBe('BR-CO-15');
    expect(f.path).toBe('totals.taxInclusive');
    expect(f.message.de).toContain(`257,30${NBSP}€`);
    expect(f.message.de).toContain(`256,30${NBSP}€`);
    expect(f.message.en).toContain('257.30');
    expect(f.message.en).toContain('256.30');
    expect(f.context).toEqual({ expected: '256.30', actual: '257.30' });
  });

  it('point at the offending line', () => {
    const invoice = makeInvoice((d) => (d.lines[2]!.vat = { category: 'S', rate: '0' }));
    const f = checkInvoice(invoice).find((x) => x.ruleId === 'BR-S-05')!;
    expect(f.path).toBe('lines[2].vat.rate');
  });

  it('are returned in a stable order', () => {
    const invoice = makeInvoice((d) => {
      d.lines[0]!.vat = { category: 'S', rate: '0' };
      d.seller.vatId = '123';
    });
    expect(runChecks(invoice).map((f) => f.ruleId)).toEqual(
      runChecks(invoice).map((f) => f.ruleId),
    );
  });

  it('BR-E-01 and friends demand exactly one breakdown: two for the same category is an error', () => {
    const invoice = validFor('E');
    const declared = declaredOf(invoice, (t) => t.vat.push({ ...clone(t.vat[0]!), rate: '5' }));
    expect(ids(checkTotals(invoice, declared))).toContain('BR-E-01');
  });

  it('BR-S-01 allows several S breakdowns (7 % and 19 %)', () => {
    expect(ids(runChecks(makeInvoice()))).not.toContain('BR-S-01');
  });
});

describe('BR-CO-17 is checked exactly, stricter than the validator tolerance of 1.00 (ADR-0007)', () => {
  it('flags a VAT amount that is one cent off', () => {
    const invoice = makeInvoice();
    const declared = declaredOf(invoice, (t) => {
      t.vat[1]!.tax = cents(t.vat[1]!.tax - 1);
      t.taxTotal = cents(t.taxTotal - 1);
      t.taxInclusive = cents(t.taxInclusive - 1);
      t.payable = cents(t.payable - 1);
    });
    expect(ids(checkTotals(invoice, declared))).toEqual(['BR-CO-17', 'BR-S-09']);
  });
});

describe('checks never mutate their input', () => {
  it('leaves invoice and totals untouched', () => {
    const invoice = makeInvoice();
    const declared = computeTotals(invoice);
    const before = JSON.stringify([invoice, declared]);
    runChecks(invoice, declared);
    expect(JSON.stringify([invoice, declared])).toBe(before);
    expect(baseInput.lines).toHaveLength(3);
  });
});

describe('buyer identification demanded by a VAT category (BR-AE-02, BR-IC-02, BR-O-02)', () => {
  const buyerFindings = (invoice: Invoice, ruleId: RuleId) =>
    checkInvoice(invoice).filter((f) => f.ruleId === ruleId && f.path === 'buyer');

  it('reverse charge (AE) needs a buyer VAT id or a legal registration id', () => {
    const invoice = validFor('AE', (d) => {
      delete d.buyer.vatId;
    });
    const findings = buyerFindings(invoice, 'BR-AE-02');
    expect(findings).toHaveLength(1);
    expect(findings[0]?.message.de).toContain('Käufer');
    expect(findings[0]?.message.en).toContain('buyer');
  });

  it('a legal registration id is enough for the buyer of a reverse charge supply (BT-47)', () => {
    const invoice = validFor('AE', (d) => {
      delete d.buyer.vatId;
      d.buyer.legalRegistrationId = 'HRB 99999';
    });
    expect(buyerFindings(invoice, 'BR-AE-02')).toEqual([]);
  });

  it('intra-community supply (K) needs the buyer VAT id; a registration id is not enough', () => {
    const invoice = validFor('K', (d) => {
      delete d.buyer.vatId;
      d.buyer.legalRegistrationId = 'HRB 99999';
    });
    expect(buyerFindings(invoice, 'BR-IC-02')).toHaveLength(1);
  });

  it('"not subject to VAT" (O) must not name a buyer VAT id', () => {
    const invoice = validFor('O', (d) => {
      d.buyer.vatId = 'DE987654328';
    });
    expect(buyerFindings(invoice, 'BR-O-02')).toHaveLength(1);
  });

  it('allowances and charges report the buyer problem under their own rule numbers', () => {
    const invoice = validFor('AE', (d) => {
      delete d.buyer.vatId;
      d.allowances = [{ amount: 100, reason: 'Nachlass', vat: { category: 'AE', rate: '0' } }];
      d.charges = [{ amount: 100, reason: 'Zuschlag', vat: { category: 'AE', rate: '0' } }];
    });
    const ids = checkInvoice(invoice)
      .filter((f) => f.path === 'buyer')
      .map((f) => f.ruleId)
      .sort();
    expect(ids).toEqual(['BR-AE-02', 'BR-AE-03', 'BR-AE-04']);
  });
});
