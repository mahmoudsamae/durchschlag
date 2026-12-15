import type { InvoiceInput } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import { checkFormat } from './format-checks.js';
import { EINVOICE_FORMATS } from './formats.js';
import { validateWithKosit } from './kosit.js';
import { localServices } from './pipeline.js';
import { SELLER_CONTACT, variant } from './test-support/fixtures.js';
import { generateXml } from './xml.js';

// Evidence for the Storno decision in ADR-0007 ("Credit notes and Storno"). KoSIT (EN 16931 and XRechnung 3.0.2
// rules) accepts all three representations, so the validator does not decide the question; our product rules do:
// 381 with positive amounts and a BT-25 reference is the only one buildEInvoice lets through.

const negate = (d: InvoiceInput) => {
  d.lines = d.lines.map((l) => ({ ...l, quantity: `-${l.quantity}` }));
  d.allowances = (d.allowances ?? []).map((a) => ({ ...a, amount: -a.amount }));
};

const VARIANTS = {
  '381, positive amounts, BT-25': () => undefined,
  '381, negative amounts': negate,
  '380, negative amounts': (d: InvoiceInput) => {
    negate(d);
    d.documentType = '380';
  },
  '381, positive amounts, no BT-25': (d: InvoiceInput) => {
    delete d.precedingInvoice;
  },
} as const;

const OURS: Record<keyof typeof VARIANTS, string[]> = {
  '381, positive amounts, BT-25': [],
  '381, negative amounts': ['DS-381-SIGN'],
  '380, negative amounts': [],
  '381, positive amounts, no BT-25': ['DS-381-REF'],
};

describe.each(EINVOICE_FORMATS)('Storno representations in %s', (format) => {
  it.each(Object.keys(VARIANTS) as (keyof typeof VARIANTS)[])('%s', async (label) => {
    const invoice = variant('credit-note-381', VARIANTS[label]);
    const mapping = { sellerContact: SELLER_CONTACT };
    const xml = await generateXml(invoice, format, mapping);
    if (!xml.ok) throw new Error(xml.error.message);
    const report = await validateWithKosit(xml.value, localServices().kosit);
    if (!report.ok) throw new Error(JSON.stringify(report.error));

    expect(report.value.accepted, 'KoSIT accepts every variant').toBe(true);
    expect(checkFormat(invoice, format, mapping).map((f) => f.ruleId)).toEqual(OURS[label]);
  });
});
