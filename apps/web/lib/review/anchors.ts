import type { ReviewSubject } from './demo';
import { type Box, locateValue, type TextItem, type ValueKind } from './locate';
import type { PrintedKey } from './model';

// Where each extracted value sits on the original. Uses the EXTRACTED values, not the edited ones: the original
// does not change while the reviewer types. Line values are searched in the row of the line's name.

/** Labels of the totals block in the einvoice HTML template (packages/einvoice/src/html.ts). */
const PRINTED_LABELS: Readonly<Record<PrintedKey, string>> = {
  lineTotal: 'Summe Positionen',
  taxExclusive: 'Gesamt netto',
  taxTotal: 'Umsatzsteuer',
  taxInclusive: 'Gesamt brutto',
  payable: 'Zahlbetrag',
};

export function locateFields(
  pages: readonly (readonly TextItem[])[],
  demo: ReviewSubject,
): Record<string, Box> {
  const out: Record<string, Box> = {};
  const put = (path: string, value: string | undefined, kind: ValueKind, near?: Box): void => {
    if (value === undefined) return;
    const box = locateValue(pages, value, kind, { near });
    if (box) out[path] = box;
  };
  const x = demo.extraction;
  put('issueDate', x.issueDate?.value, 'date');
  put('dueDate', x.dueDate?.value, 'date');
  put('deliveryDate', x.deliveryDate?.value, 'date');
  put('buyerReference', x.buyerReference?.value, 'text');
  for (const key of ['name', 'street', 'postalCode', 'city', 'vatId', 'email'] as const) {
    put(`buyer.${key}`, x.buyer?.[key]?.value, 'text');
  }
  x.lines.forEach((l, i) => {
    const at = `lines[${String(i)}]`;
    put(`${at}.name`, l.name?.value, 'text');
    const row = out[`${at}.name`];
    if (row === undefined) return;
    put(`${at}.quantity`, l.quantity?.value, 'quantity', row);
    put(`${at}.unitPrice`, l.unitPrice?.value, 'price', row);
    put(`${at}.vatRate`, l.vatRate?.value, 'rate', row);
  });
  for (const list of ['allowances', 'charges'] as const) {
    x[list].forEach((a, i) => {
      const at = `${list}[${String(i)}]`;
      put(`${at}.reason`, a.reason?.value, 'text');
      put(`${at}.amount`, a.amount?.value, 'amount', out[`${at}.reason`]);
    });
  }
  put('exemptionText', demo.exemptions[0]?.text, 'text');
  for (const [key, label] of Object.entries(PRINTED_LABELS)) {
    const anchor = locateValue(pages, label, 'text');
    if (anchor)
      put(`printed.${key}`, demo.printed[key as PrintedKey] ?? undefined, 'amount', anchor);
  }
  return out;
}
