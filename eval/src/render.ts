import {
  addCents,
  type Cents,
  formatCents,
  formatCentsDe,
  lineNetCents,
  negateCents,
  parseCents,
  parsePrice,
  parseQuantity,
  parseVatRate,
  subCents,
  sumCents,
  vatAmountCents,
  ZERO_CENTS,
} from '@durchschlag/core';
import { type DocxItem, docxFile, type XlsxCell, xlsxFile } from '@durchschlag/ooxml/testing';
import { pdfFile, type PdfText } from '@durchschlag/worker/testing';

import { type AdjustmentSpec, type LineSpec, SELLER_LINE, type Spec } from './specs.js';

// Renders a spec as the file a small business would send. All amounts come from packages/core (integer cents,
// ADR-0007): line nets, VAT per rate, totals. Only the printed representation is built here.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const ok = <T>(r: { ok: true; value: T } | { ok: false }): T => {
  if (!r.ok) throw new Error('fixture value does not parse');
  return r.value;
};

export interface Totals {
  readonly nets: readonly Cents[];
  readonly lineTotal: Cents;
  readonly net: Cents;
  readonly taxes: ReadonlyArray<readonly [rate: string, tax: Cents]>;
  readonly gross: Cents;
}

export function totalsOf(spec: Spec): Totals {
  const nets = spec.lines.map((l) => lineNetCents(ok(parseQuantity(l.quantity)), ok(parsePrice(l.unitPrice))));
  const lineTotal = sumCents(nets);
  const amount = (a: AdjustmentSpec) => ok(parseCents(a.amount));
  const allowances = spec.allowances ?? [];
  const charges = spec.charges ?? [];
  const net = addCents(subCents(lineTotal, sumCents(allowances.map(amount))), sumCents(charges.map(amount)));
  const bases = new Map<string, Cents>();
  const add = (rate: string, c: Cents) => bases.set(rate, addCents(bases.get(rate) ?? ZERO_CENTS, c));
  spec.lines.forEach((l, i) => add(l.vatRate, nets[i] ?? ZERO_CENTS));
  for (const a of allowances) add(a.vatRate, negateCents(amount(a)));
  for (const c of charges) add(c.vatRate, amount(c));
  const taxes = [...bases.entries()]
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([rate, base]) => [rate, vatAmountCents(base, ok(parseVatRate(rate)))] as const);
  const gross = addCents(net, sumCents(taxes.map(([, t]) => t)));
  return { nets, lineTotal, net, taxes, gross };
}

interface Printer {
  readonly money: (c: Cents) => string;
  readonly number: (canonical: string) => string;
  readonly date: (iso: string) => string;
  readonly rate: (rate: string) => string;
}

const de: Printer = {
  money: (c) => formatCentsDe(c),
  number: (n) => n.replace('.', ','),
  date: (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`,
  rate: (r) => `${r.replace('.', ',')} %`,
};

const en: Printer = {
  money: (c) => {
    const [whole = '', cents = ''] = formatCents(c).split('.');
    return `EUR ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${cents}`;
  },
  number: (n) => n,
  date: (iso) => `${String(Number(iso.slice(8, 10)))} ${MONTHS[Number(iso.slice(5, 7)) - 1] ?? ''} ${iso.slice(0, 4)}`,
  rate: (r) => `${r} %`,
};

const LEITWEG = /^\d{2,12}(-[0-9A-Za-z]{1,30})?-\d{2}$/;

interface Labels {
  readonly buyer: string;
  readonly title: string;
  readonly issue: string;
  readonly delivery: string;
  readonly due: string;
  readonly reference: string;
  readonly header: readonly string[];
  readonly lineTotal: string;
  readonly net: string;
  readonly tax: (rate: string) => string;
  readonly gross: string;
  readonly seller: string;
}

function labelsOf(spec: Spec, p: Printer): Labels {
  if (spec.layout === 'english') {
    return {
      buyer: 'Bill to:',
      title: `INVOICE ${spec.number}`,
      issue: 'Invoice date:',
      delivery: 'Delivery date:',
      due: 'Due date:',
      reference: 'Customer no.:',
      header: ['No.', 'Description', 'Qty', 'Unit', 'Unit price', 'VAT', 'Amount'],
      lineTotal: 'Subtotal',
      net: 'Net total',
      tax: (r) => `VAT ${p.rate(r)}`,
      gross: 'Total',
      seller: 'Beispiel Beratung GmbH · Musterstraße 1 · 93047 Regensburg · Germany · VAT ID DE123456788',
    };
  }
  if (spec.layout === 'unusual') {
    return {
      buyer: 'Auftraggeber:',
      title: `Beleg ${spec.number}`,
      issue: 'Abrechnungstag:',
      delivery: 'Leistung erbracht am:',
      due: 'Bitte überweisen bis:',
      reference: 'Unser Zeichen:',
      header: ['Lfd', 'Was', 'Wie viel', 'Einheit', 'Je Stück', 'Steuer', 'Zusammen'],
      lineTotal: 'Zwischensumme',
      net: 'Netto gesamt',
      tax: (r) => `MwSt. ${p.rate(r)}`,
      gross: 'Endsumme',
      seller: 'Gartenbedarf Muster e. K. · Am Feld 4 · 93080 Pentling · USt-IdNr. DE987654320',
    };
  }
  return {
    buyer: 'Rechnung an:',
    title: `${spec.documentType === '381' ? 'Rechnungskorrektur' : 'Rechnung'} ${spec.number}`,
    issue: 'Rechnungsdatum:',
    delivery: 'Leistungsdatum:',
    due: 'Zahlbar bis:',
    reference: spec.buyerReference && LEITWEG.test(spec.buyerReference) ? 'Leitweg-ID:' : 'Kundennummer:',
    header: ['Pos', 'Bezeichnung', 'Menge', 'Einheit', 'Einzelpreis', 'USt', 'Betrag'],
    lineTotal: 'Summe Positionen',
    net: 'Summe netto',
    tax: (r) => `USt ${p.rate(r)}`,
    gross: 'Gesamtbetrag',
    seller: SELLER_LINE,
  };
}

const printerOf = (spec: Spec) => (spec.layout === 'english' ? en : de);

/** Label/value pairs of the document header, in print order. */
function headerPairs(spec: Spec, l: Labels, p: Printer): Array<[string, string]> {
  const pairs: Array<[string, string]> = [[l.issue, p.date(spec.issueDate)]];
  if (spec.deliveryDate) pairs.push([l.delivery, p.date(spec.deliveryDate)]);
  if (spec.dueDate) pairs.push([l.due, p.date(spec.dueDate)]);
  if (spec.buyerReference) pairs.push([l.reference, spec.buyerReference]);
  return pairs;
}

function buyerLines(spec: Spec): string[] {
  const b = spec.buyer;
  const place = spec.layout === 'english' ? `${b.city} ${b.postalCode}` : `${b.postalCode} ${b.city}`;
  return [b.name, b.street, place, ...(b.countryLine ? [b.countryLine] : [])];
}

function lineCells(line: LineSpec, i: number, net: Cents, p: Printer): string[] {
  return [String(i + 1), line.name, p.number(line.quantity), line.unit, p.money(ok(parseCents(line.unitPrice))), p.rate(line.vatRate), p.money(net)];
}

/** Totals rows: label and printed amount. */
function totalRows(spec: Spec, t: Totals, l: Labels, p: Printer): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  const adjustments = [...(spec.allowances ?? []), ...(spec.charges ?? [])];
  if (adjustments.length > 0) {
    rows.push([l.lineTotal, p.money(t.lineTotal)]);
    for (const a of spec.allowances ?? []) rows.push([a.reason, p.money(negateCents(ok(parseCents(a.amount))))]);
    for (const c of spec.charges ?? []) rows.push([c.reason, p.money(ok(parseCents(c.amount)))]);
  }
  rows.push([l.net, p.money(t.net)]);
  for (const [rate, tax] of t.taxes) rows.push([l.tax(rate), p.money(tax)]);
  rows.push([l.gross, p.money(t.gross)]);
  return rows;
}

const PAYMENT_NOTE = 'Bitte überweisen Sie den Betrag auf IBAN DE89 3704 0044 0532 0130 00 (Beispielbank).';

function renderDocx(spec: Spec): Buffer {
  const p = printerOf(spec);
  const l = labelsOf(spec, p);
  const t = totalsOf(spec);
  const items: DocxItem[] = [
    l.seller,
    l.buyer,
    ...buyerLines(spec),
    l.title,
    ...headerPairs(spec, l, p).map(([a, b]) => `${a} ${b}`),
    [l.header, ...spec.lines.map((line, i) => lineCells(line, i, t.nets[i] ?? ZERO_CENTS, p))],
    totalRows(spec, t, l, p),
    ...(spec.terms ? [spec.terms] : []),
    PAYMENT_NOTE,
  ];
  return docxFile(items);
}

function renderXlsx(spec: Spec): Buffer {
  const p = printerOf(spec);
  const l = labelsOf(spec, p);
  const t = totalsOf(spec);
  const num = (c: Cents) => Number(formatCents(c));
  const rows: XlsxCell[][] = [[l.seller], []];
  const pairs = headerPairs(spec, l, p);
  const left = [l.buyer, ...buyerLines(spec)];
  for (let i = 0; i < Math.max(left.length, pairs.length); i++) {
    const pair = pairs[i];
    rows.push([left[i] ?? null, null, null, pair?.[0] ?? null, pair?.[1] ?? null]);
  }
  rows.push([], [l.title], l.header.slice());
  const first = rows.length + 1; // 1-based row of the first line
  spec.lines.forEach((line, i) => {
    const r = first + i;
    const net = num(t.nets[i] ?? ZERO_CENTS);
    rows.push([
      i + 1,
      line.name,
      Number(line.quantity),
      line.unit,
      Number(line.unitPrice),
      p.rate(line.vatRate),
      spec.formulas ? { formula: `C${String(r)}*E${String(r)}`, cached: net } : net,
    ]);
  });
  rows.push([]);
  const last = first + spec.lines.length - 1;
  const adjustments = [...(spec.allowances ?? []), ...(spec.charges ?? [])];
  const totalRow = (label: string, value: XlsxCell) => rows.push([null, null, null, null, null, label, value]);
  if (adjustments.length > 0) {
    totalRow(l.lineTotal, num(t.lineTotal));
    for (const a of spec.allowances ?? []) totalRow(a.reason, -num(ok(parseCents(a.amount))));
    for (const c of spec.charges ?? []) totalRow(c.reason, num(ok(parseCents(c.amount))));
  }
  totalRow(l.net, spec.formulas ? { formula: `SUM(G${String(first)}:G${String(last)})`, cached: num(t.net) } : num(t.net));
  for (const [rate, tax] of t.taxes) totalRow(l.tax(rate), num(tax));
  totalRow(l.gross, num(t.gross));
  if (spec.terms) rows.push([], [spec.terms]);
  rows.push([], [PAYMENT_NOTE]);
  return xlsxFile([rows]);
}

const COLUMNS = [45, 72, 270, 320, 378, 452, 500] as const;
const ROWS_PER_PAGE = 22;

function renderPdf(spec: Spec): Buffer {
  if (spec.layout === 'image') return pdfFile([{ image: true }]);
  const p = printerOf(spec);
  const l = labelsOf(spec, p);
  const t = totalsOf(spec);
  const pages: PdfText[][] = [[]];
  let page = pages[0] as PdfText[];
  const text = (s: string, x: number, y: number, extra: Partial<PdfText> = {}) => page.push({ text: s, x, y, ...extra });

  text(l.seller, 45, 50, { size: 7 });
  text(l.buyer, 45, 100);
  const pairs = headerPairs(spec, l, p);
  buyerLines(spec).forEach((s, i) => {
    text(s, 45, 115 + i * 15);
  });
  pairs.forEach(([a, b], i) => {
    text(a, 340, 115 + i * 15);
    text(b, 460, 115 + i * 15);
  });
  text(l.title, 45, 210, { size: 14, bold: true });

  const header = (y: number) => {
    l.header.forEach((h, i) => {
      text(h, COLUMNS[i] ?? 0, y, { bold: true });
    });
  };
  let y = 250;
  header(y);
  let carried = ZERO_CENTS;
  spec.lines.forEach((line, i) => {
    if (i > 0 && i % ROWS_PER_PAGE === 0) {
      text(spec.layout === 'english' ? 'Carried forward' : 'Übertrag', COLUMNS[1], y + 20);
      text(p.money(carried), COLUMNS[6], y + 20);
      text(`Seite ${String(pages.length)} von 2`, 45, 800, { size: 8 });
      page = [];
      pages.push(page);
      text(`${l.title} · Seite ${String(pages.length)}`, 45, 50, { size: 8 });
      y = 80;
      header(y);
      y += 15;
      text(spec.layout === 'english' ? 'Brought forward' : 'Übertrag', COLUMNS[1], y);
      text(p.money(carried), COLUMNS[6], y);
    }
    y += 15;
    const net = t.nets[i] ?? ZERO_CENTS;
    carried = addCents(carried, net);
    lineCells(line, i, net, p).forEach((cell, c) => {
      text(cell, COLUMNS[c] ?? 0, y);
    });
  });
  y += 30;
  for (const [label, amount] of totalRows(spec, t, l, p)) {
    text(label, 340, y);
    text(amount, COLUMNS[6], y);
    y += 15;
  }
  if (spec.terms) text(spec.terms, 45, y + 15, { size: 9 });
  text(PAYMENT_NOTE, 45, y + 30, { size: 8 });
  if (pages.length > 1) text(`Seite ${String(pages.length)} von 2`, 45, 800, { size: 8 });
  return pdfFile(pages.map((texts) => ({ texts })));
}

export function render(spec: Spec): Buffer {
  if (spec.format === 'docx') return renderDocx(spec);
  if (spec.format === 'xlsx') return renderXlsx(spec);
  return renderPdf(spec);
}
