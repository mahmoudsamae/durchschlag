// Fictitious RECEIVED e-invoices for tests, eval, screenshots and the example data of a demo sandbox (ADR-0006;
// `@durchschlag/einvoice/testing`). Never for a real company. Generated from one typed invoice by @e-invoice-eu/core in each syntax; IBANs are published
// documentation examples, not real accounts.

import { computeTotals, type Invoice, type InvoiceInput, InvoiceSchema } from '@durchschlag/core';
import { FormatFactoryService, InvoiceService, type Logger } from '@e-invoice-eu/core';

import { FORMAT_SPECS } from '../formats.js';
import { toLibraryInput } from '../mapping.js';

export const INCOMING_FIXTURE_FORMATS = ['CII', 'XRECHNUNG-CII', 'UBL', 'XRECHNUNG-UBL'] as const;
export type IncomingFixtureFormat = (typeof INCOMING_FIXTURE_FORMATS)[number];

export const SUPPLIER_IBAN = 'DE89370400440532013000';
export const OTHER_IBAN = 'DE02120300000000202051';

/** A flour mill invoicing the demo bakery: two lines, two VAT rates, one Skonto level. */
export const incomingInput: InvoiceInput = {
  documentType: '380',
  number: 'MW-2026-0417',
  issueDate: '2026-12-07',
  dueDate: '2026-12-21',
  currency: 'EUR',
  buyerReference: 'BAECKEREI-MUSTER-EINKAUF',
  delivery: { date: '2026-12-04' },
  seller: {
    name: 'Mehlwerk Nord GmbH',
    address: { street: 'Speicherweg 8', postalCode: '24937', city: 'Flensburg', country: 'DE' },
    vatId: 'DE111111125',
    taxRegistrationId: '22/815/08154',
    email: 'rechnung@mehlwerk-nord.example',
  },
  buyer: {
    name: 'Bäckerei Muster GmbH',
    address: { street: 'Musterstraße 1', postalCode: '93047', city: 'Regensburg', country: 'DE' },
    vatId: 'DE123456788',
    email: 'rechnung@baeckerei-muster.example',
  },
  lines: [
    {
      id: '1',
      name: 'Weizenmehl Type 550, 25 kg',
      quantity: '40',
      unitCode: 'H87',
      unitPrice: '14.20',
      vat: { category: 'S', rate: '7' },
    },
    {
      id: '2',
      name: 'Palettenpfand',
      quantity: '2',
      unitCode: 'H87',
      unitPrice: '12.50',
      vat: { category: 'S', rate: '19' },
    },
  ],
  skonto: [{ days: 7, percent: '2' }],
  payment: {
    meansCode: '58',
    iban: SUPPLIER_IBAN,
    bic: 'COBADEFFXXX',
    remittanceInfo: 'MW-2026-0417',
  },
};

const silent: Logger = { log: () => undefined, warn: () => undefined, error: () => undefined };
const service = new InvoiceService(silent);
const factory = new FormatFactoryService();

export const incomingInvoiceOf = (change: Partial<InvoiceInput> = {}): Invoice =>
  InvoiceSchema.parse({ ...incomingInput, ...change });

/**
 * The XML of a received invoice in one syntax and profile. `wrongPayable` breaks it on purpose (the amount due no
 * longer matches the total with VAT: BR-CO-16).
 */
export async function incomingXml(
  format: IncomingFixtureFormat,
  change: Partial<InvoiceInput> = {},
  options: { readonly wrongPayable?: boolean } = {},
): Promise<string> {
  const invoice = incomingInvoiceOf(change);
  const totals = computeTotals(invoice);
  const input = toLibraryInput(
    invoice,
    options.wrongPayable ? { ...totals, payable: (totals.payable + 100) as never } : totals,
    format.startsWith('XRECHNUNG') ? 'xrechnung' : 'zugferd',
    {
      sellerContact: {
        name: 'Frauke Beispiel',
        phone: '+49 461 000000',
        email: 'rechnung@mehlwerk-nord.example',
      },
    },
  );
  const out = await service.generate(input, {
    format,
    lang: 'de-de',
  });
  if (typeof out !== 'string') throw new Error('expected XML text');
  return out;
}

export const incomingCustomizationId = (format: IncomingFixtureFormat): string =>
  format.startsWith('XRECHNUNG')
    ? FORMAT_SPECS.xrechnung.customizationId
    : factory.info(format).customizationID;
