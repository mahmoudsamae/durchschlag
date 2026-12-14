// Test support only: excluded from the build (tsconfig.build.json) and not exported from index.ts.
// Fictitious data, ported from spikes/01-einvoice-pipeline/src/fixture.ts (reference only).
import { type Invoice, InvoiceSchema, type InvoiceInput } from './contracts.js';

/** Payment instructions from tenant master data. The IBAN is a published documentation example, not a real account. */
export const BASE_PAYMENT = {
  meansCode: '58',
  iban: 'DE89370400440532013000',
  bic: 'COBADEFFXXX',
  remittanceInfo: 'RE-2026-0001',
  paymentTerms: 'Zahlbar bis 28.12.2026 ohne Abzug.',
} as const;

export const baseInput: InvoiceInput = {
  documentType: '380',
  number: 'RE-2026-0001',
  issueDate: '2026-12-14',
  dueDate: '2026-12-28',
  currency: 'EUR',
  buyerReference: 'CAFE-BEISPIEL-EK-01',
  seller: {
    name: 'Bäckerei Muster GmbH',
    address: { street: 'Musterstraße 1', postalCode: '93047', city: 'Regensburg', country: 'DE' },
    // Fictitious; valid format: DE + 8 digits + check digit.
    vatId: 'DE123456788',
    email: 'rechnung@baeckerei-muster.example',
  },
  buyer: {
    name: 'Café Beispiel GmbH',
    address: { street: 'Beispielweg 2', postalCode: '93049', city: 'Regensburg', country: 'DE' },
    vatId: 'DE987654328',
    email: 'einkauf@cafe-beispiel.example',
  },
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
  payment: { ...BASE_PAYMENT },
};

/**
 * Totals of `baseInput`, calculated by hand:
 * lines 90.00 + 60.00 + 85.00 = 235.00; allowance 5.00; net 230.00;
 * 7 %: taxable 145.00 -> 10.15; 19 %: taxable 85.00 -> 16.15; VAT 26.30; gross and payable 256.30.
 */
export const BASE_TOTALS = {
  lineTotal: 23500,
  allowanceTotal: 500,
  chargeTotal: 0,
  taxExclusive: 23000,
  taxTotal: 2630,
  taxInclusive: 25630,
  prepaid: 0,
  roundingAmount: 0,
  payable: 25630,
  vat: [
    { category: 'S', rate: '7', taxable: 14500, tax: 1015 },
    { category: 'S', rate: '19', taxable: 8500, tax: 1615 },
  ],
} as const;

/** Deep copy of plain JSON data (no `structuredClone`: core has no DOM or Node typings). */
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** A parsed, valid invoice. `mutate` edits a deep copy of the input before it is parsed again. */
export function makeInvoice(mutate?: (draft: InvoiceInput) => void): Invoice {
  const draft = clone(baseInput);
  mutate?.(draft);
  return InvoiceSchema.parse(draft);
}
