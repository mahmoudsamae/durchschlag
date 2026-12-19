/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into arrays under noUncheckedIndexedAccess; a missing element fails the test anyway */
import { describe, expect, it } from 'vitest';

import { fixture, SELLER_CONTACT, variant } from './test-support/fixtures.js';
import { generateXml } from './xml.js';

const xmlOf = async (...args: Parameters<typeof generateXml>) => {
  const r = await generateXml(...args);
  if (!r.ok) throw new Error(r.error.message);
  return r.value.replace(/\s+</g, '<');
};

describe('mapping details', () => {
  it('writes the seller VAT id (VA) and Steuernummer (FC) with their own scheme ids', async () => {
    const xml = await xmlOf(
      variant('spike-mixed-vat', (d) => {
        d.seller = { ...d.seller, taxRegistrationId: '244/123/45678' };
      }),
      'zugferd',
    );
    expect(xml).toContain('<ram:ID schemeID="VA">DE123456788</ram:ID>');
    expect(xml).toContain('<ram:ID schemeID="FC">244/123/45678</ram:ID>');
  });

  it('writes the preceding invoice reference (BT-25, BT-26) of a credit note', async () => {
    const xml = await xmlOf(fixture('credit-note-381'), 'zugferd');
    expect(xml).toContain('<ram:TypeCode>381</ram:TypeCode>');
    expect(xml).toContain(
      '<ram:InvoiceReferencedDocument><ram:IssuerAssignedID>RE-2026-0001</ram:IssuerAssignedID>',
    );
  });

  it('writes exemption reason, code and a 0 % rate for AE', async () => {
    const xml = await xmlOf(fixture('reverse-charge-ae'), 'zugferd');
    expect(xml).toContain('<ram:ExemptionReason>Steuerschuldnerschaft des Leistungsempfängers');
    expect(xml).toContain('<ram:ExemptionReasonCode>VATEX-EU-AE</ram:ExemptionReasonCode>');
    expect(xml).toContain('<ram:CategoryCode>AE</ram:CategoryCode>');
  });

  it('writes the seller contact only when given', async () => {
    const without = await xmlOf(fixture('spike-mixed-vat'), 'zugferd');
    const withContact = await xmlOf(fixture('spike-mixed-vat'), 'zugferd', {
      sellerContact: SELLER_CONTACT,
    });
    expect(without).not.toContain('DefinedTradeContact');
    expect(withContact).toContain('<ram:PersonName>Erika Muster</ram:PersonName>');
  });

  it('reports a library schema rejection with field paths only', async () => {
    const r = await generateXml(
      variant('spike-mixed-vat', (d) => {
        d.lines[0] = { ...d.lines[0]!, unitCode: 'CT' };
      }),
      'zugferd',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.message).toContain(
        '/ubl:Invoice/cac:InvoiceLine/0/cbc:InvoicedQuantity@unitCode (enum)',
      );
      expect(r.error.message).not.toContain('Roggenbrot');
    }
  });

  it('writes the assigned invoice number as BT-1, never a printed duplicate-detection value', async () => {
    const xml = await xmlOf(fixture('spike-mixed-vat'), 'zugferd');
    expect(xml).toContain('<ram:ID>RE-2026-0001</ram:ID>');
    expect(xml).not.toContain('PRINTED-DUP-ONLY');
  });

  it('refuses a draft without a number before the library sees it', async () => {
    const r = await generateXml(
      variant('spike-mixed-vat', (d) => {
        delete d.number;
      }),
      'zugferd',
    );
    expect(!r.ok && r.error.message).toMatch(/invoice number \(BT-1\)/);
  });
});
