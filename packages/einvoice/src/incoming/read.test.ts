import { checkIncomingTotals, computeTotals, formatCents } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import {
  INCOMING_FIXTURE_FORMATS,
  incomingInvoiceOf,
  incomingXml,
  SUPPLIER_IBAN,
} from '../testing/incoming.js';
import { parseIncomingXml } from './decode.js';
import { elementsInOrder, readIncomingInvoice } from './read.js';

const read = (xml: string) => {
  const parsed = parseIncomingXml(Buffer.from(xml));
  if (!parsed.ok) throw new Error(parsed.code);
  return { parsed, invoice: readIncomingInvoice(parsed) };
};

describe('reading a received invoice', () => {
  const expected = incomingInvoiceOf();
  const totals = computeTotals(expected);

  it.each(INCOMING_FIXTURE_FORMATS)(
    '%s: every field, the same in both syntaxes',
    async (format) => {
      const { invoice, parsed } = read(await incomingXml(format));
      expect(invoice.syntax).toBe(format.endsWith('UBL') ? 'ubl' : 'cii');
      expect(invoice.profile).toContain('urn:cen.eu:en16931:2017');
      expect(invoice).toMatchObject({
        number: 'MW-2026-0417',
        typeCode: '380',
        creditNote: false,
        issueDate: '2026-12-07',
        dueDate: '2026-12-21',
        deliveryDate: '2026-12-04',
        currency: 'EUR',
        buyerReference: 'BAECKEREI-MUSTER-EINKAUF',
        seller: {
          name: 'Mehlwerk Nord GmbH',
          vatId: 'DE111111125',
          taxNumber: '22/815/08154',
          street: 'Speicherweg 8',
          postalCode: '24937',
          city: 'Flensburg',
          country: 'DE',
          contact: 'Frauke Beispiel',
        },
        buyer: { name: 'Bäckerei Muster GmbH', vatId: 'DE123456788' },
        accounts: [{ iban: SUPPLIER_IBAN, bic: 'COBADEFFXXX' }],
        paymentMeansCode: '58',
        paymentReference: 'MW-2026-0417',
        skonto: [{ days: 7, percent: '2.00', base: null }],
        problems: [],
      });
      expect(invoice.lines.map((l) => [l.name, l.quantity, l.unitCode, l.category])).toEqual([
        ['Weizenmehl Type 550, 25 kg', '40', 'H87', 'S'],
        ['Palettenpfand', '2', 'H87', 'S'],
      ]);
      expect(invoice.totals.payable).toBe(formatCents(totals.payable));
      expect(invoice.vatGroups).toHaveLength(2);
      expect(checkIncomingTotals(invoice)).toEqual({ differences: [], unchecked: [] });

      // Each source points at the element that holds the value.
      const elements = elementsInOrder(parsed.root);
      for (const [field, value] of [
        ['number', 'MW-2026-0417'],
        ['seller.vatId', 'DE111111125'],
        ['accounts[0].iban', SUPPLIER_IBAN],
        ['totals.payable', formatCents(totals.payable)],
      ] as const) {
        expect(elements[invoice.sources[field] ?? -1]?.text.trim(), field).toBe(value);
      }
    },
  );

  it('reads a UBL credit note', () => {
    const xml = `<CreditNote xmlns="urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"
      xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"
      xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2">
      <cbc:ID>G-1</cbc:ID><cbc:CreditNoteTypeCode>381</cbc:CreditNoteTypeCode>
      <cac:PaymentMeans><cbc:PaymentDueDate>2026-12-30+01:00</cbc:PaymentDueDate></cac:PaymentMeans>
      <cac:CreditNoteLine><cbc:CreditedQuantity unitCode="H87">2</cbc:CreditedQuantity></cac:CreditNoteLine>
    </CreditNote>`;
    expect(read(xml).invoice).toMatchObject({
      number: 'G-1',
      creditNote: true,
      dueDate: '2026-12-30',
      lines: [{ quantity: '2', unitCode: 'H87' }],
    });
  });

  it('lists unreadable values instead of guessing, and cuts absurd text', () => {
    const xml = `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2">
      <ID>${'9'.repeat(5000)}</ID><IssueDate>07.12.2026</IssueDate>
      <LegalMonetaryTotal><PayableAmount>1.234,56</PayableAmount><PrepaidAmount>+.5</PrepaidAmount></LegalMonetaryTotal>
    </Invoice>`;
    const { invoice } = read(xml);
    expect(invoice.issueDate).toBeNull();
    expect(invoice.totals).toMatchObject({ payable: null, prepaid: '0.5' });
    expect(invoice.number).toHaveLength(200);
    expect(invoice.problems).toEqual([
      { field: 'number', code: 'truncated' },
      { field: 'issueDate', code: 'unreadable' },
      { field: 'totals.payable', code: 'unreadable' },
    ]);
  });
});
