// Fictitious invoice for the spike. No real companies, persons or accounts.
// All money is integer cents; VAT rates are integer percent.

export type Cents = number & { readonly __brand: 'Cents' };
export const cents = (n: number): Cents => {
  if (!Number.isSafeInteger(n)) throw new Error(`not integer cents: ${n}`);
  return n as Cents;
};

export type VatRate = 7 | 19;

export interface Address {
  street: string;
  postalCode: string;
  city: string;
  country: 'DE';
}

export interface Party {
  name: string;
  address: Address;
  vatId: string;
  email: string;
}

export interface Seller extends Party {
  contact: { name: string; phone: string; email: string };
  iban: string;
  bic: string;
}

export interface LineItem {
  id: string;
  name: string;
  quantity: number;
  unitCode: 'H87' | 'C62'; // UN/ECE Rec 20: piece, unit
  unitPrice: Cents; // net
  vatRate: VatRate;
}

export interface DocumentAllowance {
  reason: string;
  reasonCode: '95'; // UNTDID 5189 "Discount" (only code the spike needs)
  amount: Cents; // net
  vatRate: VatRate;
}

export interface InvoiceData {
  number: string;
  issueDate: string; // YYYY-MM-DD
  dueDate: string;
  deliveryDate: string;
  buyerReference: string;
  currency: 'EUR';
  seller: Seller;
  buyer: Party;
  lines: LineItem[];
  allowance: DocumentAllowance;
  paymentTerms: string;
}

export interface VatBreakdown {
  rate: VatRate;
  taxable: Cents;
  tax: Cents;
}

export interface Totals {
  lineTotal: Cents; // BT-106
  allowanceTotal: Cents; // BT-107
  taxExclusive: Cents; // BT-109
  taxTotal: Cents; // BT-110
  taxInclusive: Cents; // BT-112
  payable: Cents; // BT-115
  vat: VatBreakdown[];
}

export const lineNet = (l: LineItem): Cents => cents(Math.round(l.quantity * l.unitPrice));

/** Computes all document totals in integer cents. VAT per rate is rounded half-up once per category. */
export function computeTotals(inv: InvoiceData): Totals {
  const rates = [...new Set(inv.lines.map((l) => l.vatRate))].sort((a, b) => a - b);
  const vat = rates.map((rate) => {
    const lines = inv.lines.filter((l) => l.vatRate === rate).reduce((s, l) => s + lineNet(l), 0);
    const taxable = lines - (inv.allowance.vatRate === rate ? inv.allowance.amount : 0);
    return { rate, taxable: cents(taxable), tax: cents(Math.round((taxable * rate) / 100)) };
  });
  const lineTotal = inv.lines.reduce((s, l) => s + lineNet(l), 0);
  const taxExclusive = lineTotal - inv.allowance.amount;
  const taxTotal = vat.reduce((s, v) => s + v.tax, 0);
  return {
    lineTotal: cents(lineTotal),
    allowanceTotal: inv.allowance.amount,
    taxExclusive: cents(taxExclusive),
    taxTotal: cents(taxTotal),
    taxInclusive: cents(taxExclusive + taxTotal),
    payable: cents(taxExclusive + taxTotal),
    vat,
  };
}

export const fixture: InvoiceData = {
  number: 'RE-2026-0001',
  issueDate: '2026-12-14',
  dueDate: '2026-12-28',
  deliveryDate: '2026-12-12',
  buyerReference: 'CAFE-BEISPIEL-EK-01',
  currency: 'EUR',
  seller: {
    name: 'Bäckerei Muster GmbH',
    address: { street: 'Musterstraße 1', postalCode: '93047', city: 'Regensburg', country: 'DE' },
    // Fictitious; format DE + 8 digits + ISO 7064 MOD 11,10 check digit.
    vatId: 'DE123456788',
    email: 'rechnung@baeckerei-muster.example',
    contact: { name: 'Erika Muster', phone: '+49 941 000000', email: 'erika@baeckerei-muster.example' },
    // Widely published documentation example IBAN (not a real account).
    iban: 'DE89370400440532013000',
    bic: 'COBADEFFXXX',
  },
  buyer: {
    name: 'Café Beispiel GmbH',
    address: { street: 'Beispielweg 2', postalCode: '93049', city: 'Regensburg', country: 'DE' },
    vatId: 'DE987654328',
    email: 'einkauf@cafe-beispiel.example',
  },
  lines: [
    { id: '1', name: 'Roggenbrot 1 kg', quantity: 20, unitCode: 'H87', unitPrice: cents(450), vatRate: 7 },
    { id: '2', name: 'Buttercroissant', quantity: 50, unitCode: 'H87', unitPrice: cents(120), vatRate: 7 },
    { id: '3', name: 'Lieferpauschale Frühzustellung', quantity: 1, unitCode: 'C62', unitPrice: cents(8500), vatRate: 19 },
  ],
  allowance: { reason: 'Mengenrabatt', reasonCode: '95', amount: cents(500), vatRate: 7 },
  paymentTerms: 'Zahlbar bis 28.12.2026 ohne Abzug.',
};
