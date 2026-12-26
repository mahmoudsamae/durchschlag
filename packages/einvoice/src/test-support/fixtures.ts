// Test support only: excluded from the build. Fictitious people, companies, VAT ids and accounts (AGENTS.md rule 1).
// The IBAN is the published documentation example DE89 3704 0044 0532 0130 00, not a real account.
import { type Invoice, type InvoiceInput, InvoiceSchema } from '@durchschlag/core';

import type { SellerContact } from '../mapping.js';

export const SELLER_CONTACT: SellerContact = {
  name: 'Erika Muster',
  phone: '+49 941 0000000',
  email: 'erika.muster@baeckerei-muster.example',
};

const PAYMENT = {
  meansCode: '58',
  iban: 'DE89370400440532013000',
  bic: 'COBADEFFXXX',
  remittanceInfo: 'RE-2026-0001',
  paymentTerms: 'Zahlbar bis 28.12.2026 ohne Abzug.',
} as const;

const SELLER: InvoiceInput['seller'] = {
  name: 'Bäckerei Muster GmbH',
  address: { street: 'Musterstraße 1', postalCode: '93047', city: 'Regensburg', country: 'DE' },
  vatId: 'DE123456788',
  email: 'rechnung@baeckerei-muster.example',
};

const BUYER_DE: InvoiceInput['buyer'] = {
  name: 'Café Beispiel GmbH',
  address: { street: 'Beispielweg 2', postalCode: '93049', city: 'Regensburg', country: 'DE' },
  vatId: 'DE987654328',
  email: 'einkauf@cafe-beispiel.example',
};

/** Spike 01 invoice: mixed 7 % and 19 %, a document level discount on 7 %. Payable 256.30. */
const spike: InvoiceInput = {
  documentType: '380',
  number: 'RE-2026-0001',
  issueDate: '2026-12-14',
  dueDate: '2026-12-28',
  currency: 'EUR',
  buyerReference: 'CAFE-BEISPIEL-EK-01',
  seller: SELLER,
  buyer: BUYER_DE,
  lines: [
    {
      id: '1',
      name: 'Roggenbrot 1 kg',
      quantity: '20',
      unitCode: 'H87',
      unitPrice: '4.50',
      vat: { category: 'S', rate: '7' },
    },
    {
      id: '2',
      name: 'Buttercroissant',
      quantity: '50',
      unitCode: 'H87',
      unitPrice: '1.20',
      vat: { category: 'S', rate: '7' },
    },
    {
      id: '3',
      name: 'Lieferpauschale Frühzustellung',
      quantity: '1',
      unitCode: 'C62',
      unitPrice: '85',
      vat: { category: 'S', rate: '19' },
    },
  ],
  allowances: [
    { amount: 500, reason: 'Mengenrabatt', reasonCode: '95', vat: { category: 'S', rate: '7' } },
  ],
  delivery: { date: '2026-12-12' },
  payment: PAYMENT,
};

/**
 * Stornorechnung of the spike invoice as a credit note (BT-3 = 381) with POSITIVE amounts, which is the EN 16931
 * convention for 381, and a reference to the cancelled invoice in BT-25/BT-26 (§ 31 Abs. 5 UStDV; ADR-0007,
 * "Credit notes and Storno").
 */
const creditNote381: InvoiceInput = {
  ...spike,
  documentType: '381',
  number: 'RE-2026-0002',
  issueDate: '2026-12-15',
  dueDate: '2026-12-29',
  note: 'Stornorechnung zu Rechnung RE-2026-0001 vom 14.12.2026. Der Betrag wird erstattet.',
  precedingInvoice: { number: 'RE-2026-0001', issueDate: '2026-12-14' },
  payment: {
    ...PAYMENT,
    remittanceInfo: 'RE-2026-0002',
    paymentTerms: 'Erstattung bis 29.12.2026.',
  },
};

/** § 13b UStG: building work for a German construction company, VAT owed by the recipient (category AE). */
const reverseChargeAE: InvoiceInput = {
  documentType: '380',
  number: 'RE-2026-0003',
  issueDate: '2026-12-14',
  dueDate: '2027-01-13',
  currency: 'EUR',
  buyerReference: 'BAU-BEISPIEL-2026-17',
  seller: {
    name: 'Fliesen Muster GmbH',
    address: { street: 'Handwerkerweg 3', postalCode: '93053', city: 'Regensburg', country: 'DE' },
    vatId: 'DE123456788',
    email: 'rechnung@fliesen-muster.example',
  },
  buyer: {
    name: 'Bau Beispiel GmbH',
    address: { street: 'Baustraße 10', postalCode: '80331', city: 'München', country: 'DE' },
    vatId: 'DE987654328',
    email: 'kreditoren@bau-beispiel.example',
  },
  lines: [
    {
      id: '1',
      name: 'Fliesenarbeiten Bauvorhaben Beispielstraße 5, Bad EG',
      quantity: '32.5',
      unitCode: 'MTK',
      unitPrice: '48.00',
      vat: { category: 'AE', rate: '0' },
    },
    {
      id: '2',
      name: 'Arbeitsstunden Fliesenleger',
      quantity: '12',
      unitCode: 'HUR',
      unitPrice: '58.50',
      vat: { category: 'AE', rate: '0' },
    },
  ],
  exemptions: [
    {
      category: 'AE',
      code: 'VATEX-EU-AE',
      text: 'Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG)',
    },
  ],
  delivery: { date: '2026-12-10' },
  payment: { ...PAYMENT, remittanceInfo: 'RE-2026-0003', paymentTerms: 'Zahlbar bis 13.01.2027.' },
};

/** Intra-community supply of goods to an Austrian business (category K, § 4 Nr. 1b, § 6a UStG). */
const intraEuK: InvoiceInput = {
  documentType: '380',
  number: 'RE-2026-0004',
  issueDate: '2026-12-14',
  dueDate: '2026-12-28',
  currency: 'EUR',
  buyerReference: 'KONDITOREI-AT-4711',
  seller: SELLER,
  buyer: {
    name: 'Konditorei Beispiel GmbH',
    address: { street: 'Beispielgasse 7', postalCode: '5020', city: 'Salzburg', country: 'AT' },
    vatId: 'ATU12345675',
    email: 'einkauf@konditorei-beispiel.example',
  },
  lines: [
    {
      id: '1',
      name: 'Stollen 1 kg',
      quantity: '40',
      unitCode: 'H87',
      unitPrice: '14.90',
      vat: { category: 'K', rate: '0' },
    },
  ],
  exemptions: [
    {
      category: 'K',
      code: 'VATEX-EU-IC',
      text: 'Steuerfreie innergemeinschaftliche Lieferung (§ 4 Nr. 1b, § 6a UStG)',
    },
  ],
  delivery: { date: '2026-12-11', country: 'AT' },
  payment: { ...PAYMENT, remittanceInfo: 'RE-2026-0004' },
};

/** Export of goods to Switzerland (category G, § 4 Nr. 1a, § 6 UStG). The buyer has no EU VAT id. */
const exportG: InvoiceInput = {
  documentType: '380',
  number: 'RE-2026-0005',
  issueDate: '2026-12-14',
  dueDate: '2026-12-28',
  currency: 'EUR',
  buyerReference: 'CH-BACKWAREN-2026',
  seller: SELLER,
  buyer: {
    name: 'Backwaren Beispiel AG',
    address: { street: 'Beispielstrasse 12', postalCode: '8001', city: 'Zürich', country: 'CH' },
    email: 'einkauf@backwaren-beispiel.example',
  },
  lines: [
    {
      id: '1',
      name: 'Lebkuchen, Karton à 24 Stück',
      quantity: '15',
      unitCode: 'XCT',
      unitPrice: '36.00',
      vat: { category: 'G', rate: '0' },
    },
  ],
  exemptions: [
    {
      category: 'G',
      code: 'VATEX-EU-G',
      text: 'Steuerfreie Ausfuhrlieferung (§ 4 Nr. 1a, § 6 UStG)',
    },
  ],
  // No deliver-to country: no rule requires it for G, and in XRechnung it would need a full address (BR-DE-10/11).
  delivery: { date: '2026-12-09' },
  payment: { ...PAYMENT, remittanceInfo: 'RE-2026-0005' },
};

/** Kleinunternehmer (§ 19 UStG): no VAT charged, category E with an exemption reason. */
const kleinunternehmerE: InvoiceInput = {
  documentType: '380',
  number: 'RE-2026-0006',
  issueDate: '2026-12-14',
  dueDate: '2026-12-28',
  currency: 'EUR',
  buyerReference: 'CAFE-BEISPIEL-DESIGN',
  seller: {
    name: 'Grafikbüro Muster, Inh. Max Muster',
    address: { street: 'Atelierweg 4', postalCode: '93055', city: 'Regensburg', country: 'DE' },
    vatId: 'DE111111125',
    email: 'rechnung@grafik-muster.example',
  },
  buyer: BUYER_DE,
  lines: [
    {
      id: '1',
      name: 'Gestaltung Speisekarte Winter 2026',
      quantity: '6',
      unitCode: 'HUR',
      unitPrice: '65.00',
      vat: { category: 'E', rate: '0' },
    },
  ],
  exemptions: [
    {
      category: 'E',
      text: 'Gemäß § 19 UStG wird keine Umsatzsteuer berechnet (Kleinunternehmerregelung).',
    },
  ],
  delivery: { date: '2026-12-01' },
  payment: { ...PAYMENT, remittanceInfo: 'RE-2026-0006' },
};

/** Line level allowance and charge, plus a document level charge. */
const lineAllowanceCharge: InvoiceInput = {
  ...spike,
  number: 'RE-2026-0007',
  lines: [
    {
      id: '1',
      name: 'Hochzeitstorte dreistöckig',
      quantity: '1',
      unitCode: 'H87',
      unitPrice: '320.00',
      vat: { category: 'S', rate: '7' },
      allowances: [{ amount: 3200, reason: 'Stammkundenrabatt 10 %', reasonCode: '95' }],
      charges: [{ amount: 2500, reason: 'Sonderanfertigung Dekor', reasonCode: 'AAA' }],
    },
    {
      id: '2',
      name: 'Petits Fours',
      quantity: '120',
      unitCode: 'H87',
      unitPrice: '1.35',
      vat: { category: 'S', rate: '7' },
      allowances: [{ amount: 1000, reason: 'Mengenrabatt', reasonCode: '95' }],
    },
  ],
  allowances: [],
  charges: [
    {
      amount: 4500,
      reason: 'Lieferung und Aufbau',
      reasonCode: 'FC',
      vat: { category: 'S', rate: '19' },
    },
  ],
  payment: { ...PAYMENT, remittanceInfo: 'RE-2026-0007' },
};

/**
 * Rounding edge: every line net is an exact half cent before rounding (x.xx5), so each one rounds once, away from
 * zero, and the 19 % breakdown has a half cent tie as well (taxable 0.50 x 19 % = 0.095 -> 0.10).
 */
const roundingEdge: InvoiceInput = {
  ...spike,
  number: 'RE-2026-0008',
  lines: [
    ...['1', '2', '3', '4', '5', '6', '7'].map((id) => ({
      id,
      name: `Probierhäppchen ${id}`,
      quantity: '1',
      unitCode: 'H87',
      unitPrice: '0.005',
      vat: { category: 'S' as const, rate: '7' },
    })),
    {
      id: '8',
      name: 'Gewürzmischung, abgewogen',
      quantity: '3',
      unitCode: 'GRM',
      unitPrice: '0.335',
      vat: { category: 'S', rate: '7' },
    },
    {
      id: '9',
      name: 'Tüte',
      quantity: '1',
      unitCode: 'H87',
      unitPrice: '0.495',
      vat: { category: 'S', rate: '19' },
    },
  ],
  allowances: [],
  payment: { ...PAYMENT, remittanceInfo: 'RE-2026-0008' },
};

/**
 * Seller identified by a Steuernummer (BT-32) instead of a VAT id. BR-CO-26 needs BT-29, BT-30 or BT-31, so the
 * fixture also carries the Handelsregisternummer (BT-30); the variant without it is a negative case in
 * `rule-crosscheck.services.test.ts`.
 */
const steuernummerOnly: InvoiceInput = {
  ...spike,
  number: 'RE-2026-0009',
  seller: {
    name: 'Bäckerei Muster GmbH',
    address: { street: 'Musterstraße 1', postalCode: '93047', city: 'Regensburg', country: 'DE' },
    taxRegistrationId: '244/123/45678',
    legalRegistrationId: 'HRB 99999',
    email: 'rechnung@baeckerei-muster.example',
  },
  payment: { ...PAYMENT, remittanceInfo: 'RE-2026-0009' },
};

/** XRechnung B2G: a public buyer, Leitweg-ID (fictitious, valid MOD 97-10 check digits) as buyer reference. */
const b2gLeitweg: InvoiceInput = {
  ...spike,
  number: 'RE-2026-0010',
  buyerReference: '991-12345-73',
  buyer: {
    name: 'Stadt Beispielstadt, Amt für Schulen',
    address: {
      street: 'Rathausplatz 1',
      postalCode: '93047',
      city: 'Beispielstadt',
      country: 'DE',
    },
    email: 'e-rechnung@beispielstadt.example',
  },
  payment: { ...PAYMENT, remittanceInfo: 'RE-2026-0010' },
};

/** Skonto, one level: the company default terms give way to the sentence and the due date without discount. */
const skontoOneLevel: InvoiceInput = {
  ...spike,
  number: 'RE-2026-0011',
  skonto: [{ days: 14, percent: '2' }],
  payment: { ...PAYMENT, remittanceInfo: 'RE-2026-0011' },
};

/** Skonto, two levels, with the invoice's own payment terms, for a public buyer. */
const skontoTwoLevels: InvoiceInput = {
  ...b2gLeitweg,
  number: 'RE-2026-0012',
  paymentTerms: 'Sonst zahlbar bis zum 28.12.2026 ohne Abzug.',
  skonto: [
    { days: 7, percent: '3' },
    { days: 10, percent: '1.5' },
  ],
  payment: { ...PAYMENT, remittanceInfo: 'RE-2026-0012' },
};

export const FIXTURE_INPUTS = {
  'spike-mixed-vat': spike,
  'credit-note-381': creditNote381,
  'reverse-charge-ae': reverseChargeAE,
  'intra-eu-k': intraEuK,
  'export-g': exportG,
  'kleinunternehmer-e': kleinunternehmerE,
  'line-allowance-charge': lineAllowanceCharge,
  'rounding-edge': roundingEdge,
  'steuernummer-only': steuernummerOnly,
  'xrechnung-b2g-leitweg': b2gLeitweg,
  skonto: skontoOneLevel,
  'skonto-two-levels': skontoTwoLevels,
} as const satisfies Record<string, InvoiceInput>;

export type FixtureName = keyof typeof FIXTURE_INPUTS;

/**
 * Formats each fixture can be produced in. intra-eu-k is ZUGFeRD only: category K needs a deliver-to country
 * (BR-IC-12), and XRechnung then needs the deliver-to city and post code (BR-DE-10, BR-DE-11), which the core
 * contract does not carry yet. The services test proves both halves of that statement.
 */
export const FIXTURE_FORMATS: Readonly<Record<FixtureName, readonly ('zugferd' | 'xrechnung')[]>> =
  {
    'spike-mixed-vat': ['zugferd', 'xrechnung'],
    'credit-note-381': ['zugferd', 'xrechnung'],
    'reverse-charge-ae': ['zugferd', 'xrechnung'],
    'intra-eu-k': ['zugferd'],
    'export-g': ['zugferd', 'xrechnung'],
    'kleinunternehmer-e': ['zugferd', 'xrechnung'],
    'line-allowance-charge': ['zugferd', 'xrechnung'],
    'rounding-edge': ['zugferd', 'xrechnung'],
    'steuernummer-only': ['zugferd', 'xrechnung'],
    'xrechnung-b2g-leitweg': ['zugferd', 'xrechnung'],
    skonto: ['zugferd', 'xrechnung'],
    'skonto-two-levels': ['zugferd', 'xrechnung'],
  };
export const FIXTURE_NAMES = Object.keys(FIXTURE_INPUTS) as FixtureName[];

export const fixture = (name: FixtureName): Invoice => InvoiceSchema.parse(FIXTURE_INPUTS[name]);

/** Deep copy of an input, edited by `mutate`, then parsed: for negative cases. */
export function variant(name: FixtureName, mutate: (draft: InvoiceInput) => void): Invoice {
  const draft = JSON.parse(JSON.stringify(FIXTURE_INPUTS[name])) as InvoiceInput;
  mutate(draft);
  return InvoiceSchema.parse(draft);
}
