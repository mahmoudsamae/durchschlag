import { type InvoiceData, type Totals, lineNet } from './fixture.ts';
import { money } from './mapping.ts';

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const eur = (c: number) => `${money(c as never).replace('.', ',')} €`;

/** Plain, unstyled human-readable invoice. No design work: this only feeds the PDF/A step. */
export function renderHtml(inv: InvoiceData, t: Totals): string {
  const s = inv.seller;
  const b = inv.buyer;
  const rows = inv.lines
    .map(
      (l) =>
        `<tr><td>${esc(l.id)}</td><td>${esc(l.name)}</td><td class="r">${l.quantity}</td>` +
        `<td class="r">${eur(l.unitPrice)}</td><td class="r">${l.vatRate} %</td><td class="r">${eur(lineNet(l))}</td></tr>`,
    )
    .join('\n');
  const vatRows = t.vat
    .map((v) => `<tr><td>USt ${v.rate} % auf ${eur(v.taxable)}</td><td class="r">${eur(v.tax)}</td></tr>`)
    .join('\n');

  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<title>Rechnung ${esc(inv.number)}</title>
<style>
  body { font-family: sans-serif; font-size: 10pt; margin: 0; }
  table { border-collapse: collapse; width: 100%; }
  td, th { padding: 4px; border-bottom: 1px solid #ccc; text-align: left; }
  .r { text-align: right; }
  .totals { width: 50%; margin-left: 50%; margin-top: 12px; }
</style>
</head>
<body>
<p>${esc(s.name)} · ${esc(s.address.street)} · ${esc(s.address.postalCode)} ${esc(s.address.city)}</p>
<p>${esc(b.name)}<br>${esc(b.address.street)}<br>${esc(b.address.postalCode)} ${esc(b.address.city)}</p>
<h1>Rechnung ${esc(inv.number)}</h1>
<p>Rechnungsdatum: ${inv.issueDate} · Lieferdatum: ${inv.deliveryDate} · Ihre Referenz: ${esc(inv.buyerReference)}<br>
USt-IdNr. Verkäufer: ${esc(s.vatId)} · USt-IdNr. Käufer: ${esc(b.vatId)}</p>
<table>
<thead><tr><th>Pos.</th><th>Bezeichnung</th><th class="r">Menge</th><th class="r">Einzelpreis</th><th class="r">USt</th><th class="r">Netto</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
<table class="totals">
<tr><td>Summe Positionen</td><td class="r">${eur(t.lineTotal)}</td></tr>
<tr><td>${esc(inv.allowance.reason)} (${inv.allowance.vatRate} %)</td><td class="r">−${eur(t.allowanceTotal)}</td></tr>
<tr><td>Summe netto</td><td class="r">${eur(t.taxExclusive)}</td></tr>
${vatRows}
<tr><th>Zahlbetrag</th><th class="r">${eur(t.payable)}</th></tr>
</table>
<p>${esc(inv.paymentTerms)}<br>IBAN ${esc(s.iban)} · BIC ${esc(s.bic)}</p>
</body>
</html>`;
}
