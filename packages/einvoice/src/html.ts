import {
  type Cents,
  formatCentsDe,
  formatPrice,
  formatQuantity,
  formatVatRate,
  type Invoice,
  lineNetAmount,
  parsePrice,
  parseQuantity,
  parseVatRate,
  type Party,
  type Totals,
  type VatCategoryCode,
} from '@durchschlag/core';

import { paymentTerms } from './payment-terms.js';

// The human-readable page of the hybrid PDF. Plain and readable; the design comes in session 4.
// Deterministic: the output depends only on the invoice and its totals (no clock, no locale data, no random ids),
// so the same invoice always gives the same bytes. Every value is HTML-escaped. The page loads nothing from the
// network: Gotenberg renders it offline. `money()` is the only conversion of cents in this output format.

const money = (value: Cents): string => formatCentsDe(value);

/** Non-breaking space, written as a code point so that no editor turns it into a plain space. */
const NBSP = String.fromCharCode(0xa0);

const escape = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** "1234.5" -> "1.234,50" with at least `minDecimals` decimals; no Intl, so no dependency on ICU data. */
function decimalDe(machine: string, minDecimals: number): string {
  const negative = machine.startsWith('-');
  const [int = '0', frac = ''] = (negative ? machine.slice(1) : machine).split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const decimals = frac.padEnd(minDecimals, '0');
  return `${negative ? '-' : ''}${grouped}${decimals === '' ? '' : `,${decimals}`}`;
}

function must<T>(r: { ok: true; value: T } | { ok: false }): T {
  if (!r.ok) throw new RangeError('invalid decimal: parse the invoice with InvoiceSchema first');
  return r.value;
}
const quantityDe = (s: string) => decimalDe(formatQuantity(must(parseQuantity(s))), 0);
const priceDe = (s: string) => `${decimalDe(formatPrice(must(parsePrice(s))), 2)}${NBSP}€`;
const rateDe = (s: string | undefined) =>
  s === undefined ? '–' : `${decimalDe(formatVatRate(must(parseVatRate(s))), 0)}${NBSP}%`;

/** "2026-12-14" -> "14.12.2026". */
const dateDe = (iso: string): string => {
  const [y, m, d] = iso.split('-');
  return `${d ?? ''}.${m ?? ''}.${y ?? ''}`;
};

const UNIT_LABELS: Readonly<Record<string, string>> = {
  H87: 'Stk.',
  C62: 'Stk.',
  HUR: 'Std.',
  DAY: 'Tag(e)',
  MTK: 'm²',
  MTR: 'm',
  KGM: 'kg',
  GRM: 'g',
  LTR: 'l',
  XCT: 'Karton',
};

// 381 is a credit note in EN 16931 terms. It is deliberately NOT titled "Gutschrift": in German VAT law a
// Gutschrift is a self-billed invoice (§ 14 Abs. 2 Satz 2 UStG), a different document (see ADR-0007).
const TITLES: Readonly<Record<Invoice['documentType'], string>> = {
  '380': 'Rechnung',
  '381': 'Rechnungskorrektur',
};

const CATEGORY_LABELS: Readonly<Record<VatCategoryCode, string>> = {
  S: 'Normalsatz/ermäßigt',
  Z: 'Nullsatz',
  E: 'steuerbefreit',
  AE: 'Steuerschuldnerschaft des Leistungsempfängers',
  K: 'innergemeinschaftliche Lieferung',
  G: 'Ausfuhrlieferung',
  O: 'nicht steuerbar',
};

function partyBlock(p: Party, role: string): string {
  const ids = [
    p.vatId === undefined ? '' : `USt-IdNr.: ${escape(p.vatId)}`,
    p.taxRegistrationId === undefined ? '' : `Steuernummer: ${escape(p.taxRegistrationId)}`,
    p.legalRegistrationId === undefined ? '' : escape(p.legalRegistrationId),
  ].filter((s) => s !== '');
  return `<div class="party"><div class="role">${role}</div>
<div class="name">${escape(p.name)}</div>
<div>${escape(p.address.street)}</div>
<div>${escape(p.address.postalCode)} ${escape(p.address.city)}</div>
<div>${escape(p.address.country)}</div>
${ids.map((s) => `<div class="small">${s}</div>`).join('\n')}
</div>`;
}

/** `watermark`: text across every page (fixed content repeats per page in print). Solid grey, no transparency. */
export function renderInvoiceHtml(invoice: Invoice, totals: Totals, watermark?: string): string {
  const title = TITLES[invoice.documentType];
  const meta: [string, string][] = [
    ['Nummer', invoice.number ?? '(Entwurf)'],
    ['Datum', dateDe(invoice.issueDate)],
    ...(invoice.delivery?.date === undefined
      ? []
      : ([['Leistungsdatum', dateDe(invoice.delivery.date)]] as [string, string][])),
    ...(invoice.period === undefined
      ? []
      : ([
          [
            'Leistungszeitraum',
            `${invoice.period.start === undefined ? '' : dateDe(invoice.period.start)} – ${
              invoice.period.end === undefined ? '' : dateDe(invoice.period.end)
            }`,
          ],
        ] as [string, string][])),
    ...(invoice.dueDate === undefined
      ? []
      : ([['Fällig am', dateDe(invoice.dueDate)]] as [string, string][])),
    ...(invoice.buyerReference === undefined
      ? []
      : ([['Ihre Referenz', invoice.buyerReference]] as [string, string][])),
  ];

  const lineRows = invoice.lines
    .map((line) => {
      const adjustments = [
        ...line.allowances.map((a) => ({ sign: '−', a })),
        ...line.charges.map((c) => ({ sign: '+', a: c })),
      ]
        .map(
          ({ sign, a }) =>
            `<tr class="adj"><td></td><td colspan="5">${sign} ${escape(a.reason ?? a.reasonCode ?? '')}</td><td class="num">${sign} ${money(a.amount)}</td></tr>`,
        )
        .join('\n');
      return `<tr><td>${escape(line.id)}</td><td>${escape(line.name)}</td><td class="num">${quantityDe(line.quantity)}</td><td>${escape(UNIT_LABELS[line.unitCode] ?? line.unitCode)}</td><td class="num">${priceDe(line.unitPrice)}</td><td class="num">${rateDe(line.vat.rate)}</td><td class="num">${money(lineNetAmount(line))}</td></tr>${adjustments === '' ? '' : `\n${adjustments}`}`;
    })
    .join('\n');

  const documentAdjustments = [
    ...invoice.allowances.map((a) => ({ label: 'Nachlass', sign: '−', a })),
    ...invoice.charges.map((c) => ({ label: 'Zuschlag', sign: '+', a: c })),
  ]
    .map(
      ({ label, sign, a }) =>
        // The rate in brackets is the VAT rate of the allowance or charge, so it says so ("USt 7 %").
        `<tr><td>${label}: ${escape(a.reason ?? a.reasonCode ?? '')} (USt ${rateDe(a.vat.rate)})</td><td class="num">${sign} ${money(a.amount)}</td></tr>`,
    )
    .join('\n');

  const vatRows = totals.vat
    .map(
      (v) =>
        `<tr><td>${escape(v.category)} – ${CATEGORY_LABELS[v.category]}</td><td class="num">${rateDe(v.rate)}</td><td class="num">${money(v.taxable)}</td><td class="num">${money(v.tax)}</td></tr>${
          v.exemptionReason === undefined && v.exemptionReasonCode === undefined
            ? ''
            : `\n<tr class="adj"><td colspan="4">${escape(v.exemptionReason ?? v.exemptionReasonCode ?? '')}</td></tr>`
        }`,
    )
    .join('\n');

  const totalRows: [string, Cents, boolean][] = [
    ['Summe Positionen', totals.lineTotal, false],
    ...(invoice.allowances.length === 0
      ? []
      : ([['Summe Nachlässe', totals.allowanceTotal, false]] as [string, Cents, boolean][])),
    ...(invoice.charges.length === 0
      ? []
      : ([['Summe Zuschläge', totals.chargeTotal, false]] as [string, Cents, boolean][])),
    ['Gesamt netto', totals.taxExclusive, false],
    ['Umsatzsteuer', totals.taxTotal, false],
    ['Gesamt brutto', totals.taxInclusive, false],
    ...(invoice.prepaid === undefined
      ? []
      : ([['Bereits gezahlt', totals.prepaid, false]] as [string, Cents, boolean][])),
    ...(invoice.roundingAmount === undefined
      ? []
      : ([['Rundung', totals.roundingAmount, false]] as [string, Cents, boolean][])),
    [invoice.documentType === '381' ? 'Erstattungsbetrag' : 'Zahlbetrag', totals.payable, true],
  ];

  const payment = invoice.payment;
  // The page shows what a person reads; the machine-readable Skonto entries are in the XML only.
  const terms = paymentTerms(invoice, totals.payable)
    .prose.map((line) => `<div>${escape(line)}</div>`)
    .join('\n');
  const paymentBlock =
    payment === undefined
      ? ''
      : `<section class="payment"><h2>Zahlung</h2>
<div>Überweisung an: IBAN ${escape(payment.iban.replace(/(.{4})(?=.)/g, '$1 '))}${payment.bic === undefined ? '' : `, BIC ${escape(payment.bic)}`}</div>
${payment.remittanceInfo === undefined ? '' : `<div>Verwendungszweck: ${escape(payment.remittanceInfo)}</div>`}
${terms}
</section>`;

  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<title>${escape(title)} ${escape(invoice.number ?? '')}</title>
<style>
@page { size: A4; margin: 18mm 16mm 18mm 20mm; }
body { font-family: "DejaVu Sans", "Liberation Sans", Arial, sans-serif; font-size: 9.5pt; color: #111; margin: 0; }
h1 { font-size: 16pt; margin: 0 0 4mm; }
h2 { font-size: 10.5pt; margin: 6mm 0 2mm; }
.parties { display: flex; justify-content: space-between; gap: 10mm; margin-bottom: 8mm; }
.party .role { font-size: 8pt; color: #555; text-transform: uppercase; letter-spacing: 0.05em; }
.party .name { font-weight: bold; }
.small { font-size: 8pt; color: #333; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 1.2mm 1.5mm; vertical-align: top; }
thead th { border-bottom: 1px solid #111; font-size: 8.5pt; }
tbody tr td { border-bottom: 1px solid #ddd; }
tr.adj td { color: #444; font-size: 8.5pt; border-bottom: none; }
.num { text-align: right; white-space: nowrap; }
.meta td:first-child { color: #555; width: 35mm; }
.totals { width: 55%; margin-left: auto; margin-top: 4mm; }
.totals tr.grand td { font-weight: bold; border-top: 1px solid #111; }
.note { margin-top: 6mm; }
${
  watermark === undefined
    ? ''
    : `.watermark { position: fixed; top: 115mm; left: -10mm; width: 194mm; text-align: center; transform: rotate(-35deg); z-index: -1; font-size: 27pt; font-weight: bold; color: #dcdcdc; }
.note { white-space: pre-line; }
`
}</style>
</head>
<body>
${watermark === undefined ? '' : `<div class="watermark">${escape(watermark)}</div>\n`}<div class="parties">
${partyBlock(invoice.seller, 'Rechnungssteller')}
${partyBlock(invoice.buyer, 'Rechnungsempfänger')}
</div>
<h1>${escape(title)}</h1>
<table class="meta">
${meta.map(([k, v]) => `<tr><td>${k}</td><td>${escape(v)}</td></tr>`).join('\n')}
</table>
<h2>Positionen</h2>
<table class="lines">
<thead><tr><th>Pos.</th><th>Bezeichnung</th><th class="num">Menge</th><th>Einheit</th><th class="num">Einzelpreis</th><th class="num">USt</th><th class="num">Betrag netto</th></tr></thead>
<tbody>
${lineRows}
</tbody>
</table>
${documentAdjustments === '' ? '' : `<table class="totals">\n${documentAdjustments}\n</table>`}
<h2>Umsatzsteuer</h2>
<table class="vat">
<thead><tr><th>Kategorie</th><th class="num">Satz</th><th class="num">Bemessungsgrundlage</th><th class="num">Steuer</th></tr></thead>
<tbody>
${vatRows}
</tbody>
</table>
<table class="totals">
${totalRows.map(([label, value, grand]) => `<tr${grand ? ' class="grand"' : ''}><td>${label}</td><td class="num">${money(value)}</td></tr>`).join('\n')}
</table>
${invoice.note === undefined ? '' : `<p class="note">${escape(invoice.note)}</p>`}
${paymentBlock}
</body>
</html>
`;
}
