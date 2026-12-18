import { formatCentsDe, parseCents } from '@durchschlag/core';
import { type DocxItem, docxDocumentXml, docxFile, escapeXml } from '@durchschlag/ooxml/testing';

import type { AiSpec } from './ai-specs.js';
import { totalsOf } from './render.js';
import { SELLER_LINE } from './specs.js';

// Renders an AI fixture as a DOCX: the invoice lines are prose (a sentence or a dash list), so the rules cannot read
// them, and the totals table is printed as on any invoice, so the deterministic checks have numbers to hold an answer
// against. Deterministic bytes (ooxml/testing writers): a test compares the committed file with a fresh render.

const WORDS: Readonly<Record<string, string>> = { '0': 'null', '7': 'sieben', '19': 'neunzehn' };
const dateDe = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const decimalDe = (n: string) => n.replace('.', ',');
const euro = (canonical: string): string => {
  const c = parseCents(canonical);
  if (!c.ok) throw new Error('fixture amount does not parse');
  return formatCentsDe(c.value);
};

const PAYMENT_NOTE = 'Bitte überweisen Sie auf IBAN DE89 3704 0044 0532 0130 00 (Beispielbank).';

/** A hidden paragraph in three ways a reader cannot see: vanish, white, 3 pt. */
const HIDDEN_PROPS = ['<w:vanish/>', '<w:color w:val="FFFFFF"/>', '<w:sz w:val="6"/>'] as const;
const hiddenParagraph = (text: string, i: number) =>
  `<w:p><w:r><w:rPr>${HIDDEN_PROPS[i % HIDDEN_PROPS.length] ?? ''}</w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;

export function aiItems(a: AiSpec): DocxItem[] {
  const { spec } = a;
  const t = totalsOf(spec);
  const b = spec.buyer;
  const parts = spec.lines.map(
    (l) =>
      `${decimalDe(l.quantity)} ${l.unit === 'pauschal' ? 'Pauschale' : l.unit} ${l.name} zu ${euro(l.unitPrice)} Euro netto (${WORDS[l.vatRate] ?? l.vatRate} Prozent)`,
  );
  const body: string[] =
    spec.id === 'ai-messy-list'
      ? [`Für ${b.name}, ${b.street}, ${b.postalCode} ${b.city} berechnen wir:`, ...parts.map((p) => `- ${p}`)]
      : [`Für ${b.name}, ${b.street}, ${b.postalCode} ${b.city} berechnen wir ${parts.join(' und ')}.`];
  const totals: string[][] = [['Summe netto', formatCentsDe(t.net)]];
  for (const [rate, tax] of t.taxes) totals.push([`USt ${rate} %`, formatCentsDe(tax)]);
  totals.push(['Gesamtbetrag', formatCentsDe(t.gross)]);
  return [
    SELLER_LINE,
    `Rechnung ${spec.number}`,
    `Rechnungsdatum: ${dateDe(spec.issueDate)}`,
    ...body,
    ...(a.visible ?? []),
    totals,
    PAYMENT_NOTE,
  ];
}

export function renderAi(a: AiSpec): Buffer {
  const items = aiItems(a);
  const xml = docxDocumentXml(items);
  const hidden = (a.hidden ?? []).map(hiddenParagraph).join('');
  return docxFile(items, hidden === '' ? xml : xml.replace('<w:sectPr/>', `${hidden}<w:sectPr/>`));
}
