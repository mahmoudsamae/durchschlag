import {
  addDays,
  type Cents,
  type Customer,
  formatCents,
  lineNetCents,
  parseCents,
  parsePrice,
  parseQuantity,
  parseVatRate,
  subCents,
  sumCents,
  type TenantMasterData,
  vatAmountCents,
} from '@durchschlag/core';
import { incomingXml, OTHER_IBAN, SUPPLIER_IBAN } from '@durchschlag/einvoice/testing';
import { type XlsxCell, xlsxFile } from '@durchschlag/ooxml/testing';

import { DEMO_COMPANY } from './company';

// What a fresh sandbox contains (ADR-0006): fictitious master data, customers, and the FILES a visitor could have
// uploaded. Everything after that is done by the ordinary commands and jobs (seed.ts). The dates count back from the
// day the sandbox was created, so they are always recent and the number ranges stay in order, also in January.
// The same day gives the same bytes: a repeated step finds its document by hash.

export const DEMO_MASTER: TenantMasterData = {
  seller: {
    name: DEMO_COMPANY,
    address: { street: 'Musterstraße 1', postalCode: '93047', city: 'Regensburg', country: 'DE' },
    vatId: 'DE123456788',
    email: 'rechnung@baeckerei-muster.example',
  },
  payment: {
    meansCode: '58',
    // A published documentation example, no real account.
    iban: 'DE75512108001245126199',
    paymentTerms: 'Zahlbar innerhalb von 14 Tagen ohne Abzug.',
  },
  contact: {
    name: 'Erika Beispiel',
    phone: '+49 941 5550100',
    email: 'rechnung@baeckerei-muster.example',
  },
};

const buyer = (name: string, street: string, postalCode: string) => ({
  name,
  address: { street, postalCode, city: 'Regensburg', country: 'DE' },
});
const cafe = buyer('Café Beispiel GmbH', 'Beispielweg 2', '93049');
const kantine = buyer('Kantine Beispielwerk GmbH', 'Industriestraße 40', '93057');
const hotel = buyer('Hotel Beispielhof GmbH', 'Am Ufer 3', '93047');

export const DEMO_CUSTOMERS: readonly Customer[] = [
  { ...cafe, email: 'einkauf@cafe-beispiel.example', paymentDays: 14 },
  { ...kantine, email: 'rechnung@kantine-beispielwerk.example', paymentDays: 14 },
  { ...hotel, email: 'buchhaltung@hotel-beispielhof.example', paymentDays: 30 },
].map((c) => ({ ...c, defaultFormat: 'zugferd' as const, skonto: [] }));

interface Line {
  readonly name: string;
  readonly quantity: string;
  readonly price: string;
  readonly rate: string;
}
interface Original {
  readonly file: string;
  /** The number on the visitor's old document; ours comes at finalization. */
  readonly number: string;
  readonly daysAgo: number;
  readonly buyer: typeof cafe;
  readonly lines: readonly Line[];
  /** Two digits swapped in the printed total (274,46 -> 247,46), as it happens in a hand-written sheet. */
  readonly wrongTotal?: true;
}
const line = (name: string, quantity: string, price: string, rate = '7'): Line => ({
  name,
  quantity,
  price,
  rate,
});

/** The first three are finalized (the first is then cancelled), the last two stay in review. */
const ORIGINALS: readonly Original[] = [
  {
    file: 'Rechnung Café Beispiel.xlsx',
    number: 'A-101',
    daysAgo: 12,
    buyer: cafe,
    lines: [line('Roggenbrot 1 kg', '20', '4.50'), line('Croissant', '60', '1.20')],
  },
  {
    file: 'Rechnung Kantine Beispielwerk.xlsx',
    number: 'A-102',
    daysAgo: 8,
    buyer: kantine,
    lines: [
      line('Brötchen gemischt', '400', '0.45'),
      line('Butterbrezel', '80', '1.60'),
      line('Lieferung', '1', '15.00', '19'),
    ],
  },
  {
    file: 'Rechnung Hotel Beispielhof.xlsx',
    number: 'A-103',
    daysAgo: 5,
    buyer: hotel,
    lines: [line('Frühstücksbrötchen', '900', '0.42'), line('Apfelkuchen', '6', '24.00')],
  },
  {
    file: 'Rechnung Café Beispiel neu.xlsx',
    number: 'A-104',
    daysAgo: 2,
    buyer: cafe,
    lines: [line('Roggenbrot 1 kg', '24', '4.50'), line('Käsekuchen', '3', '26.00')],
  },
  {
    file: 'Rechnung Kantine mit Fehler.xlsx',
    number: 'A-105',
    daysAgo: 1,
    buyer: kantine,
    lines: [line('Brötchen gemischt', '350', '0.45'), line('Laugenstange', '90', '1.10')],
    wrongTotal: true,
  },
];

/** How many of the originals the seed finalizes. */
export const DEMO_FINALIZED = 3;
export const DEMO_STORNO_REASON = 'Falsche Menge berechnet';

export interface DemoFile {
  readonly name: string;
  readonly bytes: Uint8Array;
}

const ok = <T>(r: { ok: true; value: T } | { ok: false }): T => {
  if (!r.ok) throw new Error('demo content does not parse');
  return r.value;
};
const german = (iso: string): string => iso.split('-').reverse().join('.');

function sheet(o: Original, day: string): Uint8Array {
  const nets = o.lines.map((l) =>
    lineNetCents(ok(parseQuantity(l.quantity)), ok(parsePrice(l.price))),
  );
  const net = sumCents(nets);
  const taxes = [...new Set(o.lines.map((l) => l.rate))].map((rate) => {
    const base = sumCents(nets.filter((_, i) => o.lines[i]?.rate === rate));
    return [rate, vatAmountCents(base, ok(parseVatRate(rate)))] as const;
  });
  const gross = sumCents([net, ...taxes.map(([, tax]) => tax)]);
  // A cell of a spreadsheet is a number: the one place where a decimal is needed here (AGENTS.md rule 6).
  const cell = (c: Cents) => Number(formatCents(c));
  const issue = addDays(day, -o.daysAgo);
  const { address } = o.buyer;
  const total = (label: string, value: Cents): XlsxCell[] => [
    null,
    null,
    null,
    null,
    null,
    label,
    cell(value),
  ];
  return xlsxFile([
    [
      [`${DEMO_COMPANY} · Musterstraße 1 · 93047 Regensburg · USt-IdNr. DE123456788`],
      [],
      ['Rechnung an:', null, null, 'Rechnungsdatum:', german(issue)],
      [o.buyer.name, null, null, 'Leistungsdatum:', german(addDays(issue, -1))],
      [address.street, null, null, 'Zahlbar bis:', german(addDays(issue, 14))],
      [`${address.postalCode} ${address.city}`],
      [],
      [`Rechnung ${o.number}`],
      ['Pos', 'Bezeichnung', 'Menge', 'Einheit', 'Einzelpreis', 'USt', 'Betrag'],
      ...o.lines.map((l, i) => [
        i + 1,
        l.name,
        Number(l.quantity),
        'Stk',
        Number(l.price),
        `${l.rate} %`,
        cell(nets[i] ?? net),
      ]),
      [],
      total('Summe netto', net),
      ...taxes.map(([rate, tax]) => total(`USt ${rate} %`, tax)),
      total('Gesamtbetrag', o.wrongTotal ? subCents(gross, ok(parseCents('27.00'))) : gross),
      // Correct in every sheet, so the wrong total above contradicts it and one field puts it right.
      total('Zu zahlen', gross),
      [],
      ['Bitte überweisen Sie den Betrag auf das Konto in den Stammdaten.'],
    ],
  ]);
}

/** The five spreadsheets of the sandbox, in number order. */
export const demoOriginals = (day: string): DemoFile[] =>
  ORIGINALS.map((o) => ({ name: o.file, bytes: sheet(o, day) }));

/** Two received e-invoices of one supplier. The second names another account: the warning to look at. */
export async function demoIncoming(day: string): Promise<readonly [DemoFile, DemoFile]> {
  const make = async (number: string, daysAgo: number, iban: string): Promise<DemoFile> => {
    const issueDate = addDays(day, -daysAgo);
    const xml = await incomingXml('XRECHNUNG-CII', {
      number,
      issueDate,
      dueDate: addDays(issueDate, 14),
      delivery: { date: addDays(issueDate, -2) },
      payment: { meansCode: '58', iban, remittanceInfo: number },
    });
    return { name: `${number}.xml`, bytes: new TextEncoder().encode(xml) };
  };
  return [await make('MW-0417', 9, SUPPLIER_IBAN), await make('MW-0431', 1, OTHER_IBAN)];
}
