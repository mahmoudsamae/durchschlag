import { describe, expect, it } from 'vitest';

import { InvoiceSchema } from './contracts.js';
import { buildInvoice, InvoiceDraftSchema, TenantMasterDataSchema } from './draft.js';
import { runChecks } from './checks.js';
import { baseInput, BASE_PAYMENT, BASE_TOTALS, clone } from './test-fixtures.js';
import { computeTotals } from './totals.js';

/** What the review screen edits: the reference invoice without seller, payment, number and currency. */
const draftInput = (): Record<string, unknown> => {
  const { documentType, issueDate, dueDate, buyerReference, buyer, lines, allowances, delivery } =
    clone(baseInput);
  return { documentType, issueDate, dueDate, buyerReference, buyer, lines, allowances, delivery };
};

const masterInput = () => ({ seller: clone(baseInput.seller), payment: clone(BASE_PAYMENT) });

describe('InvoiceDraftSchema: what the review screen edits', () => {
  it('parses buyer, dates, lines, allowances and charges, and notes', () => {
    const draft = InvoiceDraftSchema.parse({
      ...draftInput(),
      note: 'Vielen Dank für Ihren Auftrag.',
      charges: [{ amount: 300, reason: 'Fracht', vat: { category: 'S', rate: '7' } }],
    });
    expect(draft.buyer.name).toBe('Café Beispiel GmbH');
    expect(draft.lines).toHaveLength(3);
    expect(draft.allowances).toHaveLength(1);
    expect(draft.charges).toHaveLength(1);
    expect(draft.note).toBe('Vielen Dank für Ihren Auftrag.');
  });

  it('fills the optional lists with empty defaults', () => {
    const d = draftInput();
    delete d['allowances'];
    const draft = InvoiceDraftSchema.parse(d);
    expect(draft.allowances).toEqual([]);
    expect(draft.charges).toEqual([]);
    expect(draft.exemptions).toEqual([]);
  });

  it.each([
    ['seller identity', { seller: baseInput.seller }],
    ['payment information', { payment: BASE_PAYMENT }],
    ['a top-level IBAN', { iban: 'DE89370400440532013000' }],
    ['an invoice number (assigned at finalization)', { number: 'RE-2026-0002' }],
    ['a currency', { currency: 'EUR' }],
  ])('rejects %s: it is attached from master data, not edited', (_label, extra) => {
    expect(InvoiceDraftSchema.safeParse({ ...draftInput(), ...extra }).success).toBe(false);
  });

  it('still requires at least one line and a valid buyer', () => {
    expect(InvoiceDraftSchema.safeParse({ ...draftInput(), lines: [] }).success).toBe(false);
    const d = draftInput();
    delete d['buyer'];
    expect(InvoiceDraftSchema.safeParse(d).success).toBe(false);
  });
});

describe('TenantMasterDataSchema', () => {
  it('holds the seller identity and the payment information', () => {
    const master = TenantMasterDataSchema.parse(masterInput());
    expect(master.seller.name).toBe('Bäckerei Muster GmbH');
    expect(master.payment.iban).toBe('DE89370400440532013000');
  });

  it('rejects a bad IBAN and unknown keys', () => {
    const bad = { ...masterInput(), payment: { ...BASE_PAYMENT, iban: 'DE89370400440532013001' } };
    expect(TenantMasterDataSchema.safeParse(bad).success).toBe(false);
    expect(TenantMasterDataSchema.safeParse({ ...masterInput(), secret: 'x' }).success).toBe(false);
  });
});

describe('buildInvoice: draft + master data = full invoice', () => {
  const draft = InvoiceDraftSchema.parse(draftInput());
  const master = TenantMasterDataSchema.parse(masterInput());
  const invoice = buildInvoice(draft, master);

  it('attaches seller and payment from master data and fixes the currency to EUR', () => {
    expect(invoice.seller).toEqual(master.seller);
    expect(invoice.payment).toEqual(master.payment);
    expect(invoice.currency).toBe('EUR');
    expect(invoice.number).toBeUndefined();
  });

  it('keeps everything the review screen edited', () => {
    expect(invoice.buyer).toEqual(draft.buyer);
    expect(invoice.lines).toEqual(draft.lines);
    expect(invoice.allowances).toEqual(draft.allowances);
    expect(invoice.issueDate).toBe(draft.issueDate);
  });

  it('passes every core check with no finding', () => {
    expect(runChecks(invoice)).toEqual([]);
  });

  it('produces the totals of the reference invoice', () => {
    const totals = computeTotals(invoice);
    expect(totals.payable).toBe(BASE_TOTALS.payable);
    expect(totals.taxTotal).toBe(BASE_TOTALS.taxTotal);
  });

  it('is accepted by the invoice contract after a JSON round trip', () => {
    const roundTripped = JSON.parse(JSON.stringify(invoice)) as unknown;
    expect(InvoiceSchema.safeParse(roundTripped).success).toBe(true);
  });

  it('cannot be redirected by the draft: the draft has no way to carry payment details', () => {
    const smuggled = InvoiceDraftSchema.safeParse({
      ...draftInput(),
      payment: { meansCode: '58', iban: 'GB82WEST12345698765432' },
    });
    expect(smuggled.success).toBe(false);
  });

  it('does not change its inputs', () => {
    const before = JSON.stringify([draft, master]);
    buildInvoice(draft, master);
    expect(JSON.stringify([draft, master])).toBe(before);
  });
});
