/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into arrays under noUncheckedIndexedAccess; a missing element fails the test anyway */
import {
  cents,
  computeTotals,
  type Invoice,
  type InvoiceInput,
  runChecks,
  type Totals,
} from '@durchschlag/core';
import { afterAll, describe, expect, it } from 'vitest';

import { checkFormat } from './format-checks.js';
import type { EInvoiceFormat } from './formats.js';
import { validateWithKosit } from './kosit.js';
import { localServices } from './pipeline.js';
import { type FixtureName, SELLER_CONTACT, fixture, variant } from './test-support/fixtures.js';
import { generateXml } from './xml.js';

// Cross-check: for each rule, a deliberately broken invoice goes to our checks (core runChecks + checkFormat) AND,
// bypassing them, through the XML mapping to the real KoSIT. Both must report the SAME rule id. A mismatch is a
// finding: it is either listed in KNOWN_MISMATCHES with the reason (and reported in ADR-0007 / the PR), or the test
// fails. A listed mismatch that stops mismatching also fails, so the list cannot go stale.

interface Case {
  readonly rule: string;
  readonly what: string;
  readonly format: EInvoiceFormat;
  readonly invoice: Invoice;
  /** Declared totals that differ from the computed ones (tampered document). */
  readonly totals?: Totals;
  readonly sellerContact?: boolean;
}

/** Rule -> why core and KoSIT disagree. Every entry is a finding reported in docs/adr/0007. */
const KNOWN_MISMATCHES: Readonly<Record<string, string>> = {
  'BR-CO-17 (1 cent)':
    'KoSIT accepts a VAT amount within 1.00 of taxable x rate; core checks to the cent (ADR-0007, ambiguity 1).',
};

const add = (c: number, d: number) => cents(c + d);

function tamper(
  name: FixtureName,
  edit: (t: Totals) => Totals,
): { invoice: Invoice; totals: Totals } {
  const invoice = fixture(name);
  return { invoice, totals: edit(computeTotals(invoice)) };
}

const setLine0 = (vat: { category: 'S' | 'Z'; rate: string }) => (d: InvoiceInput) => {
  d.lines[0] = { ...d.lines[0]!, vat };
};

const firstVat = (t: Totals, edit: Partial<Totals['vat'][number]>): Totals['vat'] => [
  { ...t.vat[0]!, ...edit },
  ...t.vat.slice(1),
];

const CASES: Case[] = [
  {
    rule: 'BR-CO-10',
    what: 'sum of line net amounts (BT-106) off by 1.00',
    format: 'zugferd',
    ...tamper('spike-mixed-vat', (t) => ({ ...t, lineTotal: add(t.lineTotal, 100) })),
  },
  {
    rule: 'BR-CO-13',
    what: 'total without VAT (BT-109) off by 1.00, gross and due follow',
    format: 'zugferd',
    ...tamper('spike-mixed-vat', (t) => ({
      ...t,
      taxExclusive: add(t.taxExclusive, 100),
      taxInclusive: add(t.taxInclusive, 100),
      payable: add(t.payable, 100),
    })),
  },
  {
    rule: 'BR-CO-14',
    what: 'total VAT (BT-110) is not the sum of the breakdown',
    format: 'zugferd',
    ...tamper('spike-mixed-vat', (t) => ({
      ...t,
      taxTotal: add(t.taxTotal, 100),
      taxInclusive: add(t.taxInclusive, 100),
      payable: add(t.payable, 100),
    })),
  },
  {
    rule: 'BR-CO-15',
    what: 'grand total (BT-112) +1.00, amount due follows (spike 01 negative test)',
    format: 'zugferd',
    ...tamper('spike-mixed-vat', (t) => ({
      ...t,
      taxInclusive: add(t.taxInclusive, 100),
      payable: add(t.payable, 100),
    })),
  },
  {
    rule: 'BR-CO-16',
    what: 'amount due (BT-115) +1.00',
    format: 'zugferd',
    ...tamper('spike-mixed-vat', (t) => ({ ...t, payable: add(t.payable, 100) })),
  },
  {
    rule: 'BR-S-08',
    what: 'taxable amount of the 7 % breakdown off by 1.00',
    format: 'zugferd',
    ...tamper('spike-mixed-vat', (t) => ({
      ...t,
      vat: firstVat(t, { taxable: add(t.vat[0]!.taxable, 100) }),
    })),
  },
  {
    rule: 'BR-CO-17',
    what: 'VAT of the 7 % breakdown +2.00, totals consistent',
    format: 'zugferd',
    ...tamper('spike-mixed-vat', (t) => ({
      ...t,
      vat: firstVat(t, { tax: add(t.vat[0]!.tax, 200) }),
      taxTotal: add(t.taxTotal, 200),
      taxInclusive: add(t.taxInclusive, 200),
      payable: add(t.payable, 200),
    })),
  },
  {
    rule: 'BR-CO-17 (1 cent)',
    what: 'VAT of the 7 % breakdown +0.01, totals consistent',
    format: 'zugferd',
    ...tamper('spike-mixed-vat', (t) => ({
      ...t,
      vat: firstVat(t, { tax: add(t.vat[0]!.tax, 1) }),
      taxTotal: add(t.taxTotal, 1),
      taxInclusive: add(t.taxInclusive, 1),
      payable: add(t.payable, 1),
    })),
  },
  {
    rule: 'BR-S-05',
    what: 'standard rated line with rate 0',
    format: 'zugferd',
    invoice: variant('spike-mixed-vat', setLine0({ category: 'S', rate: '0' })),
  },
  {
    rule: 'BR-Z-05',
    what: 'zero rated line with rate 7',
    format: 'zugferd',
    invoice: variant('spike-mixed-vat', setLine0({ category: 'Z', rate: '7' })),
  },
  {
    rule: 'BR-E-10',
    what: 'exempt (E) breakdown without exemption reason',
    format: 'zugferd',
    invoice: variant('kleinunternehmer-e', (d) => {
      d.exemptions = [];
    }),
  },
  {
    rule: 'BR-AE-10',
    what: 'reverse charge breakdown without exemption reason',
    format: 'zugferd',
    invoice: variant('reverse-charge-ae', (d) => {
      d.exemptions = [];
    }),
  },
  {
    rule: 'BR-AE-02',
    what: 'reverse charge, buyer without VAT id',
    format: 'zugferd',
    invoice: variant('reverse-charge-ae', (d) => {
      delete d.buyer.vatId;
    }),
  },
  {
    rule: 'BR-IC-11',
    what: 'intra-community supply without delivery date or period',
    format: 'zugferd',
    invoice: variant('intra-eu-k', (d) => {
      d.delivery = { country: 'AT' };
    }),
  },
  {
    rule: 'BR-IC-12',
    what: 'intra-community supply without deliver-to country',
    format: 'zugferd',
    invoice: variant('intra-eu-k', (d) => {
      d.delivery = { date: '2026-12-11' };
    }),
  },
  {
    rule: 'BR-IC-02',
    what: 'intra-community supply, seller with Steuernummer and HRB but no VAT id',
    format: 'zugferd',
    invoice: variant('intra-eu-k', (d) => {
      d.seller = {
        ...d.seller,
        taxRegistrationId: '244/123/45678',
        legalRegistrationId: 'HRB 99999',
      };
      delete d.seller.vatId;
    }),
  },
  {
    rule: 'BR-G-02',
    what: 'export, seller with Steuernummer and HRB but no VAT id',
    format: 'zugferd',
    invoice: variant('export-g', (d) => {
      d.seller = {
        ...d.seller,
        taxRegistrationId: '244/123/45678',
        legalRegistrationId: 'HRB 99999',
      };
      delete d.seller.vatId;
    }),
  },
  {
    rule: 'BR-CO-26',
    what: 'seller with Steuernummer only (no VAT id, no HRB, no identifier)',
    format: 'zugferd',
    invoice: variant('steuernummer-only', (d) => {
      delete d.seller.legalRegistrationId;
    }),
  },
  {
    rule: 'BR-CO-26',
    what: 'the same in XRechnung (BR-DE-16 accepts BT-32, BR-CO-26 does not)',
    format: 'xrechnung',
    sellerContact: true,
    invoice: variant('steuernummer-only', (d) => {
      delete d.seller.legalRegistrationId;
    }),
  },
  {
    rule: 'BR-DE-1',
    what: 'XRechnung without payment instructions',
    format: 'xrechnung',
    sellerContact: true,
    invoice: variant('spike-mixed-vat', (d) => {
      delete d.payment;
    }),
  },
  {
    rule: 'BR-DE-2',
    what: 'XRechnung without seller contact',
    format: 'xrechnung',
    invoice: fixture('spike-mixed-vat'),
  },
  {
    rule: 'BR-DE-15',
    what: 'XRechnung without buyer reference',
    format: 'xrechnung',
    sellerContact: true,
    invoice: variant('spike-mixed-vat', (d) => {
      delete d.buyerReference;
    }),
  },
  {
    rule: 'BR-DE-10',
    what: 'XRechnung intra-community supply: deliver-to country without city',
    format: 'xrechnung',
    sellerContact: true,
    invoice: fixture('intra-eu-k'),
  },
  {
    rule: 'BR-DE-11',
    what: 'XRechnung intra-community supply: deliver-to country without post code',
    format: 'xrechnung',
    sellerContact: true,
    invoice: fixture('intra-eu-k'),
  },
];

const kosit = localServices().kosit;
const table: string[] = [];

afterAll(() => {
  console.log(
    [
      '| Rule | Broken invoice | Format | Our checks | KoSIT (errors) | Same id |',
      '|---|---|---|---|---|---|',
      ...table,
    ].join('\n'),
  );
});

describe('core and format checks report the same rule id as KoSIT', () => {
  it.each(CASES.map((c) => [c.rule, c.what, c] as const))('%s: %s', async (_rule, _what, c) => {
    const ruleId = c.rule.replace(/ \(.*\)$/, '');
    const mapping = c.sellerContact === true ? { sellerContact: SELLER_CONTACT } : {};
    const ours = [
      ...runChecks(c.invoice, c.totals).filter((f) => f.severity === 'error'),
      ...checkFormat(c.invoice, c.format, mapping),
    ].map((f) => f.ruleId as string);

    const xml = await generateXml(
      c.invoice,
      c.format,
      mapping,
      c.totals ?? computeTotals(c.invoice),
    );
    if (!xml.ok) throw new Error(xml.error.message);
    const report = await validateWithKosit(xml.value, kosit);
    if (!report.ok) throw new Error(JSON.stringify(report.error));
    const theirs = report.value.findings.filter((f) => f.level === 'error').map((f) => f.id);

    const same = ours.includes(ruleId) && theirs.includes(ruleId);
    table.push(
      `| ${c.rule} | ${c.what} | ${c.format} | ${[...new Set(ours)].join(', ') || '–'} | ${
        [...new Set(theirs)].join(', ') || 'accepted'
      } | ${same ? 'yes' : '**NO**'} |`,
    );

    const known = KNOWN_MISMATCHES[c.rule];
    if (known === undefined) {
      expect(ours, 'our checks').toContain(ruleId);
      expect(theirs, 'KoSIT').toContain(ruleId);
    } else {
      expect(same, `listed as a known mismatch (${known}) but both now agree: remove it`).toBe(
        false,
      );
    }
  });

  it('covers at least 10 distinct rule ids', () => {
    expect(new Set(CASES.map((c) => c.rule.replace(/ \(.*\)$/, ''))).size).toBeGreaterThanOrEqual(
      10,
    );
  });
});
