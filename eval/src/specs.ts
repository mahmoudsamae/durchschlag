// The 12 eval fixtures (fictitious companies, people, VAT ids and references). One spec per document: the file is
// rendered from it AND the expected ExtractionResult is derived from it, so the two can never disagree. Amounts are
// computed with packages/core money (integer cents) in render.ts, never here.

export type Format = 'docx' | 'xlsx' | 'pdf';
export type Layout = 'standard' | 'english' | 'unusual' | 'image';

export interface LineSpec {
  readonly name: string;
  readonly quantity: string;
  /** As printed. */
  readonly unit: string;
  /** UN/ECE code the printed unit means. */
  readonly unitCode: string;
  /** Canonical decimal. */
  readonly unitPrice: string;
  readonly vatRate: string;
}

export interface AdjustmentSpec {
  readonly reason: string;
  /** Canonical decimal, positive. */
  readonly amount: string;
  readonly vatRate: string;
}

export interface Spec {
  readonly id: string;
  readonly format: Format;
  readonly layout: Layout;
  /** What the fixture is there to measure. */
  readonly purpose: string;
  readonly documentType: '380' | '381';
  readonly number: string;
  readonly issueDate: string;
  readonly deliveryDate?: string;
  readonly dueDate?: string;
  readonly buyerReference?: string;
  readonly buyer: {
    readonly name: string;
    readonly street: string;
    readonly postalCode: string;
    readonly city: string;
    /** Printed country line, if any. */
    readonly countryLine?: string;
    readonly country: string;
  };
  readonly lines: readonly LineSpec[];
  readonly allowances?: readonly AdjustmentSpec[];
  readonly charges?: readonly AdjustmentSpec[];
  /** XLSX only: line amounts and totals as formulas with cached values. */
  readonly formulas?: boolean;
  /** The same layout as another fixture: used by the template pass (learn from that one, apply to this one). */
  readonly templateFrom?: string;
  /** A line of payment terms after the totals (the Skonto fixtures). */
  readonly terms?: string;
}

const SELLER = 'Bäckerei Muster GmbH · Musterstraße 1 · 93047 Regensburg · USt-IdNr. DE123456788';

const cafe = {
  name: 'Café Beispiel GmbH',
  street: 'Beispielweg 2',
  postalCode: '93049',
  city: 'Regensburg',
  country: 'DE',
};

const line = (name: string, quantity: string, unit: string, unitCode: string, unitPrice: string, vatRate: string): LineSpec => ({
  name,
  quantity,
  unit,
  unitCode,
  unitPrice,
  vatRate,
});

export const SELLER_LINE = SELLER;

export const SPECS: readonly Spec[] = [
  {
    id: 'docx-simple',
    format: 'docx',
    layout: 'standard',
    purpose: 'German invoice, one VAT rate, every label known',
    documentType: '380',
    number: 'RE-2026-0101',
    issueDate: '2026-12-14',
    deliveryDate: '2026-12-12',
    dueDate: '2027-01-13',
    buyerReference: 'K-1042',
    buyer: cafe,
    lines: [
      line('Roggenbrot 1 kg', '20', 'Stk', 'H87', '4.50', '7'),
      line('Butterbrezel', '60', 'Stk', 'H87', '0.95', '7'),
      line('Apfelkuchen (Blech)', '2', 'Stk', 'H87', '24.00', '7'),
    ],
  },
  {
    id: 'docx-mixed-vat',
    format: 'docx',
    layout: 'standard',
    purpose: 'mixed 7 % and 19 % lines',
    documentType: '380',
    number: 'RE-2026-0102',
    issueDate: '2026-12-15',
    deliveryDate: '2026-12-15',
    dueDate: '2027-01-14',
    buyerReference: '04011000-12345-67',
    buyer: { name: 'Stadtverwaltung Beispielstadt', street: 'Rathausplatz 1', postalCode: '93055', city: 'Regensburg', country: 'DE' },
    lines: [
      line('Brotzeitplatte für 20 Personen', '1', 'pauschal', 'C62', '180.00', '7'),
      line('Kaffee (Kanne)', '6', 'Stk', 'H87', '12.50', '19'),
      line('Lieferung und Aufbau', '1.5', 'Std', 'HUR', '45.00', '19'),
    ],
  },
  {
    id: 'docx-credit-note',
    format: 'docx',
    layout: 'standard',
    purpose: 'correction invoice (Rechnungskorrektur, document type 381)',
    documentType: '381',
    number: 'GS-2026-0003',
    issueDate: '2026-12-16',
    buyerReference: 'K-1042',
    buyer: cafe,
    lines: [line('Rücknahme Apfelkuchen (Blech)', '1', 'Stk', 'H87', '24.00', '7')],
  },
  {
    id: 'docx-unusual-a',
    format: 'docx',
    layout: 'unusual',
    purpose: 'German layout with labels the rules do not know (template source)',
    documentType: '380',
    number: 'A-77',
    issueDate: '2026-12-10',
    deliveryDate: '2026-12-08',
    dueDate: '2026-12-24',
    buyer: { name: 'Gärtnerei Beispiel KG', street: 'Blumenweg 5', postalCode: '93051', city: 'Regensburg', country: 'DE' },
    lines: [
      line('Topfpflanzen Mischung', '10', 'Stk', 'H87', '3.50', '7'),
      line('Pflanzerde 40 l', '4', 'Stk', 'H87', '6.90', '19'),
    ],
  },
  {
    id: 'docx-unusual-b',
    format: 'docx',
    layout: 'unusual',
    purpose: 'same unusual layout, other values (template target)',
    documentType: '380',
    number: 'A-78',
    issueDate: '2027-01-07',
    deliveryDate: '2027-01-05',
    dueDate: '2027-01-21',
    buyer: { name: 'Gärtnerei Beispiel KG', street: 'Blumenweg 5', postalCode: '93051', city: 'Regensburg', country: 'DE' },
    lines: [
      line('Topfpflanzen Mischung', '25', 'Stk', 'H87', '3.50', '7'),
      line('Rindenmulch 60 l', '3', 'Stk', 'H87', '8.40', '19'),
      line('Tonkübel groß', '2', 'Stk', 'H87', '19.90', '19'),
    ],
    templateFrom: 'docx-unusual-a',
  },
  {
    id: 'xlsx-simple',
    format: 'xlsx',
    layout: 'standard',
    purpose: 'Excel invoice, labels and values in cells, numbers as number cells',
    documentType: '380',
    number: 'RE-2026-0201',
    issueDate: '2026-12-11',
    deliveryDate: '2026-12-09',
    dueDate: '2027-01-10',
    buyerReference: 'K-2077',
    buyer: { name: 'Fliesen Beispiel GmbH', street: 'Werkstraße 9', postalCode: '93059', city: 'Regensburg', country: 'DE' },
    lines: [
      line('Fliesen verlegen', '12.5', 'm²', 'MTK', '38.00', '19'),
      line('Fugenmasse grau', '3', 'Stk', 'H87', '14.20', '19'),
    ],
  },
  {
    id: 'xlsx-allowances',
    format: 'xlsx',
    layout: 'standard',
    purpose: 'document level allowance (Rabatt) and charge (Versandkosten)',
    documentType: '380',
    number: 'RE-2026-0202',
    issueDate: '2026-12-12',
    dueDate: '2027-01-11',
    buyerReference: 'K-2078',
    buyer: { name: 'Hotel Beispielhof GmbH', street: 'Am Ufer 3', postalCode: '93047', city: 'Regensburg', country: 'DE' },
    lines: [
      line('Handtücher Frottee', '40', 'Stk', 'H87', '9.50', '19'),
      line('Badematten', '20', 'Stk', 'H87', '12.00', '19'),
    ],
    allowances: [{ reason: 'Rabatt 5 %', amount: '31.00', vatRate: '19' }],
    charges: [{ reason: 'Versandkosten', amount: '12.90', vatRate: '19' }],
  },
  {
    id: 'xlsx-formulas',
    format: 'xlsx',
    layout: 'standard',
    purpose: 'amounts and totals are formulas: cached values only, never evaluated',
    documentType: '380',
    number: 'RE-2026-0203',
    issueDate: '2026-12-13',
    deliveryDate: '2026-12-13',
    dueDate: '2027-01-12',
    buyerReference: 'K-2079',
    buyer: { name: 'Malerbetrieb Beispiel', street: 'Farbgasse 12', postalCode: '93053', city: 'Regensburg', country: 'DE' },
    lines: [
      line('Wandfarbe weiß 10 l', '6', 'Stk', 'H87', '42.90', '19'),
      line('Abdeckfolie', '10', 'Stk', 'H87', '3.20', '19'),
      line('Arbeitszeit Geselle', '7', 'Std', 'HUR', '52.00', '19'),
    ],
    formulas: true,
  },
  {
    id: 'pdf-simple',
    format: 'pdf',
    layout: 'standard',
    purpose: 'text PDF, two-column header, positions only',
    documentType: '380',
    number: 'RE-2026-0301',
    issueDate: '2026-12-09',
    deliveryDate: '2026-12-07',
    dueDate: '2027-01-08',
    buyerReference: 'K-3001',
    buyer: cafe,
    lines: [
      line('Sauerteigbrot 750 g', '30', 'Stk', 'H87', '3.80', '7'),
      line('Croissant', '80', 'Stk', 'H87', '1.20', '7'),
    ],
  },
  {
    id: 'pdf-two-page',
    format: 'pdf',
    layout: 'standard',
    purpose: 'line table across two pages, repeated header and carry-over rows',
    documentType: '380',
    number: 'RE-2026-0302',
    issueDate: '2026-12-10',
    deliveryDate: '2026-12-10',
    dueDate: '2027-01-09',
    buyerReference: 'K-3002',
    buyer: { name: 'Kantine Beispielwerk GmbH', street: 'Industriestraße 40', postalCode: '93057', city: 'Regensburg', country: 'DE' },
    lines: Array.from({ length: 34 }, (_, i) =>
      line(`Artikel ${String(i + 1).padStart(2, '0')} Backwaren`, String((i % 5) + 1), 'Stk', 'H87', `${String(2 + (i % 7))}.${String(10 + i).slice(-2)}`, '7'),
    ),
  },
  {
    id: 'pdf-english',
    format: 'pdf',
    layout: 'english',
    purpose: 'English layout: labels, dates and number format',
    documentType: '380',
    number: 'INV-2026-0401',
    issueDate: '2026-12-14',
    deliveryDate: '2026-12-11',
    dueDate: '2027-01-13',
    buyerReference: 'C-2201',
    buyer: {
      name: 'Example Trading Ltd',
      street: '12 High Street',
      postalCode: 'SW1A 1AA',
      city: 'London',
      countryLine: 'United Kingdom',
      country: 'GB',
    },
    lines: [
      line('Consulting workshop', '2', 'days', 'DAY', '1250.00', '19'),
      line('Travel expenses (flat rate)', '1', 'flat', 'C62', '380.00', '19'),
    ],
  },
  {
    id: 'pdf-no-text-layer',
    format: 'pdf',
    layout: 'image',
    purpose: 'scan without a text layer: nothing may be invented (no OCR in this part)',
    documentType: '380',
    number: '-',
    issueDate: '2026-12-14',
    buyer: cafe,
    lines: [],
  },
];
