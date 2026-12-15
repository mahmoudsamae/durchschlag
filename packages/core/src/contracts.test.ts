/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into arrays under noUncheckedIndexedAccess; a missing element fails the test anyway */
import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  type Invoice,
  InvoiceEventSchema,
  InvoiceSchema,
  InvoiceStateSchema,
  TotalsSchema,
} from './contracts.js';
import { type Cents } from './money.js';
import { baseInput, BASE_TOTALS, clone, makeInvoice } from './test-fixtures.js';

describe('InvoiceSchema', () => {
  it('parses the reference invoice (ported from spike 01)', () => {
    const r = InvoiceSchema.safeParse(baseInput);
    expect(r.success).toBe(true);
  });

  it('accepts a preceding invoice reference (BG-3) and rejects unknown keys or a bad date in it', () => {
    const withRef = makeInvoice((d) => {
      d.documentType = '381';
      d.precedingInvoice = { number: 'RE-2026-0001', issueDate: '2026-12-14' };
    });
    expect(withRef.precedingInvoice).toEqual({ number: 'RE-2026-0001', issueDate: '2026-12-14' });
    const bad = (ref: unknown) =>
      InvoiceSchema.safeParse({ ...clone(baseInput), precedingInvoice: ref }).success;
    expect(bad({ number: 'RE-1' })).toBe(true);
    expect(bad({ number: 'RE-1', issueDate: '2026-02-30' })).toBe(false);
    expect(bad({ number: 'RE-1', iban: 'DE89370400440532013000' })).toBe(false);
    expect(bad({})).toBe(false);
  });

  it('fills defaults for optional lists', () => {
    const invoice = makeInvoice((d) => {
      delete d.allowances;
    });
    expect(invoice.allowances).toEqual([]);
    expect(invoice.charges).toEqual([]);
    expect(invoice.exemptions).toEqual([]);
  });

  it('gives amounts and nothing else the Cents brand; decimals stay strings', () => {
    expectTypeOf<Invoice['allowances'][number]['amount']>().toEqualTypeOf<Cents>();
    expectTypeOf<Invoice['lines'][number]['quantity']>().toEqualTypeOf<string>();
    expectTypeOf<Invoice['lines'][number]['unitPrice']>().toEqualTypeOf<string>();
    const invoice = makeInvoice();
    expect(invoice.allowances[0]?.amount).toBe(500);
  });

  it('allows a draft without an invoice number (the number is assigned at finalization)', () => {
    const invoice = makeInvoice((d) => {
      delete d.number;
    });
    expect(invoice.number).toBeUndefined();
  });

  const rejects: ReadonlyArray<readonly [string, (d: Record<string, unknown>) => void]> = [
    ['unknown top-level key', (d) => (d['iban'] = 'DE00')],
    ['no lines', (d) => (d['lines'] = [])],
    ['currency other than EUR', (d) => (d['currency'] = 'USD')],
    ['unsupported document type', (d) => (d['documentType'] = '384')],
    ['malformed date', (d) => (d['issueDate'] = '14.12.2026')],
    ['impossible date (30 February)', (d) => (d['issueDate'] = '2026-02-30')],
    ['impossible month', (d) => (d['issueDate'] = '2026-13-01')],
    ['non-leap 29 February', (d) => (d['issueDate'] = '2026-02-29')],
    ['seller without address', (d) => delete (d['seller'] as Record<string, unknown>)['address']],
    [
      'lower-case country code',
      (d) => ((d['seller'] as { address: { country: string } }).address.country = 'de'),
    ],
    ['empty seller name', (d) => ((d['seller'] as { name: string }).name = '  ')],
    [
      'float amount in cents',
      (d) => ((d['allowances'] as Array<{ amount: number }>)[0]!.amount = 5.5),
    ],
    [
      'amount as string',
      (d) => ((d['allowances'] as Array<{ amount: unknown }>)[0]!.amount = '5.00'),
    ],
    [
      'quantity with 5 decimals',
      (d) => ((d['lines'] as Array<{ quantity: string }>)[0]!.quantity = '1.23456'),
    ],
    [
      'price in exponent notation',
      (d) => ((d['lines'] as Array<{ unitPrice: string }>)[0]!.unitPrice = '1e3'),
    ],
    [
      'negative VAT rate',
      (d) => ((d['lines'] as Array<{ vat: { rate: string } }>)[0]!.vat.rate = '-7'),
    ],
    [
      'unknown VAT category',
      (d) => ((d['lines'] as Array<{ vat: { category: string } }>)[0]!.vat.category = 'L'),
    ],
    [
      'unknown key inside a line',
      (d) => ((d['lines'] as Array<Record<string, unknown>>)[0]!['discount'] = 1),
    ],
  ];

  it.each(rejects)('rejects %s', (_name, mutate) => {
    const draft = clone(baseInput) as unknown as Record<string, unknown>;
    mutate(draft);
    expect(InvoiceSchema.safeParse(draft).success).toBe(false);
  });

  it('accepts 29 February in a leap year', () => {
    expect(() => makeInvoice((d) => (d.issueDate = '2024-02-29'))).not.toThrow();
  });
});

describe('TotalsSchema', () => {
  it('parses a totals object and keeps amounts as Cents', () => {
    const r = TotalsSchema.safeParse(BASE_TOTALS);
    expect(r.success).toBe(true);
  });

  it('rejects a missing field', () => {
    const incomplete: Record<string, unknown> = { ...BASE_TOTALS };
    delete incomplete['payable'];
    expect(TotalsSchema.safeParse(incomplete).success).toBe(false);
  });
});

describe('InvoiceStateSchema and InvoiceEventSchema', () => {
  it('accepts known states only', () => {
    expect(InvoiceStateSchema.safeParse('in_review').success).toBe(true);
    expect(InvoiceStateSchema.safeParse('done').success).toBe(false);
  });

  it('accepts simple events and a cancel event with a document id', () => {
    expect(InvoiceEventSchema.safeParse({ type: 'approve' }).success).toBe(true);
    expect(
      InvoiceEventSchema.safeParse({ type: 'cancel', cancellationDocumentId: 'CN-1' }).success,
    ).toBe(true);
  });

  it('rejects a cancel event without a document id and unknown events', () => {
    expect(InvoiceEventSchema.safeParse({ type: 'cancel' }).success).toBe(false);
    expect(
      InvoiceEventSchema.safeParse({ type: 'cancel', cancellationDocumentId: '' }).success,
    ).toBe(false);
    expect(InvoiceEventSchema.safeParse({ type: 'explode' }).success).toBe(false);
  });
});
