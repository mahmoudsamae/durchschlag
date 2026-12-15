// Generates the review demo from the einvoice fixtures (dev only, outputs are committed):
//   public/demo/<id>.pdf      the "original" invoice, rendered by the same HTML template and Gotenberg as the pipeline
//   content/demo/<id>.json    a fake ExtractionResult for it, plus master data and the totals printed on the PDF
// Run with the local stack up (`wsl docker compose up -d --wait gotenberg`) and the packages built (`pnpm build`):
//   node apps/web/scripts/build-demo.mts
// Node 24 runs this file with its built-in type stripping. The fixtures are imported from einvoice's test support on
// purpose: the demo cannot drift from the golden fixtures. Fictitious data only (AGENTS.md rule 1).
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  computeTotals,
  type ExtractionResult,
  ExtractionResultSchema,
  formatCents,
  type Invoice,
  type Totals,
} from '@durchschlag/core';
import { renderInvoiceHtml } from '@durchschlag/einvoice';

import { fixture } from '../../../packages/einvoice/src/test-support/fixtures.ts';

const GOTENBERG = process.env['GOTENBERG_URL'] ?? 'http://127.0.0.1:3000';
const WEB = join(import.meta.dirname, '..');

type Regime = 'standard' | 'reverse-charge' | 'kleinunternehmer';

interface DemoSpec {
  readonly id: string;
  readonly fixture: Parameters<typeof fixture>[0];
  readonly regime: Regime;
  /** Extraction paths (as in the JSON) with a low confidence: the review screen marks them. */
  readonly lowConfidence: Readonly<Record<string, number>>;
  /** Cents added to the PRINTED tax total, as if the original's template rounded differently. */
  readonly printedTaxOffset?: number;
}

const DEMOS: readonly DemoSpec[] = [
  {
    id: 'baeckerei',
    fixture: 'spike-mixed-vat',
    regime: 'standard',
    lowConfidence: { 'lines[1].quantity': 0.62, 'buyer.vatId': 0.55, deliveryDate: 0.71 },
    printedTaxOffset: 1,
  },
  {
    id: 'fliesen',
    fixture: 'reverse-charge-ae',
    regime: 'reverse-charge',
    lowConfidence: { 'lines[0].quantity': 0.66, 'buyer.vatId': 0.58 },
  },
  {
    id: 'grafikbuero',
    fixture: 'kleinunternehmer-e',
    regime: 'kleinunternehmer',
    lowConfidence: { 'lines[0].unitPrice': 0.64, deliveryDate: 0.69, buyerReference: 0.74 },
  },
];

/** Stable, realistic high confidence per path, so the JSON does not change between runs. */
function confidence(spec: DemoSpec, path: string): number {
  const low = spec.lowConfidence[path];
  if (low !== undefined) return low;
  let h = 0;
  for (const ch of path) h = (h * 31 + ch.charCodeAt(0)) % 997;
  return Number((0.9 + (h % 90) / 1000).toFixed(3));
}

function extractionOf(spec: DemoSpec, inv: Invoice): ExtractionResult {
  const f = <T,>(path: string, value: T | undefined) =>
    value === undefined ? undefined : { value, confidence: confidence(spec, path) };
  const raw = {
    documentType: f('documentType', inv.documentType),
    buyer: {
      name: f('buyer.name', inv.buyer.name),
      street: f('buyer.street', inv.buyer.address.street),
      postalCode: f('buyer.postalCode', inv.buyer.address.postalCode),
      city: f('buyer.city', inv.buyer.address.city),
      country: f('buyer.country', inv.buyer.address.country),
      vatId: f('buyer.vatId', inv.buyer.vatId),
      email: f('buyer.email', inv.buyer.email),
    },
    issueDate: f('issueDate', inv.issueDate),
    dueDate: f('dueDate', inv.dueDate),
    deliveryDate: f('deliveryDate', inv.delivery?.date),
    buyerReference: f('buyerReference', inv.buyerReference),
    note: f('note', inv.note),
    lines: inv.lines.map((l, i) => ({
      name: f(`lines[${String(i)}].name`, l.name),
      quantity: f(`lines[${String(i)}].quantity`, l.quantity),
      unitCode: f(`lines[${String(i)}].unitCode`, l.unitCode),
      unitPrice: f(`lines[${String(i)}].unitPrice`, l.unitPrice),
      vatRate: f(`lines[${String(i)}].vatRate`, l.vat.rate),
    })),
    allowances: inv.allowances.map((a, i) => ({
      reason: f(`allowances[${String(i)}].reason`, a.reason),
      amount: f(`allowances[${String(i)}].amount`, formatCents(a.amount)),
      vatRate: f(`allowances[${String(i)}].vatRate`, a.vat.rate),
    })),
    charges: inv.charges.map((c, i) => ({
      reason: f(`charges[${String(i)}].reason`, c.reason),
      amount: f(`charges[${String(i)}].amount`, formatCents(c.amount)),
      vatRate: f(`charges[${String(i)}].vatRate`, c.vat.rate),
    })),
  };
  // JSON round trip drops the undefined keys; the schema then proves the fake is a valid model answer.
  return ExtractionResultSchema.parse(JSON.parse(JSON.stringify(raw)));
}

function printedTotals(totals: Totals, taxOffset: number): Totals {
  if (taxOffset === 0) return totals;
  const shift = (c: number) => (c + taxOffset) as Totals['taxTotal'];
  return {
    ...totals,
    taxTotal: shift(totals.taxTotal),
    taxInclusive: shift(totals.taxInclusive),
    payable: shift(totals.payable),
  };
}

async function renderPdf(html: string): Promise<Uint8Array> {
  const form = new FormData();
  form.append('files', new Blob([html], { type: 'text/html' }), 'index.html');
  for (const [k, v] of Object.entries({
    paperWidth: '8.27',
    paperHeight: '11.7',
    marginTop: '0',
    marginBottom: '0',
    marginLeft: '0',
    marginRight: '0',
    printBackground: 'true',
  })) {
    form.append(k, v);
  }
  // Retry 429 and 5xx with exponential backoff (AGENTS.md rule 9).
  for (let attempt = 0; ; attempt += 1) {
    const res = await fetch(`${GOTENBERG}/forms/chromium/convert/html`, {
      method: 'POST',
      body: form,
    });
    if (res.ok) return new Uint8Array(await res.arrayBuffer());
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      continue;
    }
    throw new Error(`Gotenberg answered ${String(res.status)}`);
  }
}

await mkdir(join(WEB, 'public', 'demo'), { recursive: true });
await mkdir(join(WEB, 'content', 'demo'), { recursive: true });

for (const spec of DEMOS) {
  const invoice = fixture(spec.fixture);
  const printed = printedTotals(computeTotals(invoice), spec.printedTaxOffset ?? 0);
  const pdf = await renderPdf(renderInvoiceHtml(invoice, printed));
  await writeFile(join(WEB, 'public', 'demo', `${spec.id}.pdf`), pdf);

  const demo = {
    id: spec.id,
    fixture: spec.fixture,
    regime: spec.regime,
    pdf: `/demo/${spec.id}.pdf`,
    master: { seller: invoice.seller, payment: invoice.payment },
    exemptions: invoice.exemptions,
    printed: {
      lineTotal: formatCents(printed.lineTotal),
      taxExclusive: formatCents(printed.taxExclusive),
      taxTotal: formatCents(printed.taxTotal),
      taxInclusive: formatCents(printed.taxInclusive),
      payable: formatCents(printed.payable),
    },
    extraction: extractionOf(spec, invoice),
  };
  await writeFile(
    join(WEB, 'content', 'demo', `${spec.id}.json`),
    `${JSON.stringify(demo, null, 2)}\n`,
  );
  console.log(
    `${spec.id}: ${String(pdf.byteLength)} bytes PDF, printed payable ${demo.printed.payable}`,
  );
}
