// The review demo generator (dev only, outputs are committed):
//   public/demo/<id>.pdf        the "original" invoice, rendered by the same HTML template and Gotenberg as the pipeline
//   public/demo/manifest.json   per demo: sha256 of the render input (HTML + Gotenberg fields) and of the PDF
//   content/demo/<id>.json      a fake ExtractionResult, plus master data and the totals printed on the PDF
// Gotenberg cannot produce byte-identical PDFs (the trailer /ID differs per render, docs/evidence.md), so the
// generator only re-renders a demo whose input changed, or with `force`. Running it twice changes no file.
// The fixtures come from einvoice's test support on purpose: the demo cannot drift from the golden fixtures.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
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

type Regime = 'standard' | 'reverse-charge' | 'kleinunternehmer';

export interface DemoSpec {
  readonly id: string;
  readonly fixture: Parameters<typeof fixture>[0];
  readonly regime: Regime;
  /** Extraction paths (as in the JSON) with a low confidence: the review screen marks them. */
  readonly lowConfidence: Readonly<Record<string, number>>;
  /** Cents added to the PRINTED tax total, as if the original's template rounded differently. */
  readonly printedTaxOffset?: number;
}

export const DEMOS: readonly DemoSpec[] = [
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
  const f = <T>(path: string, value: T | undefined) =>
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

/** Everything Gotenberg receives for one demo. Its hash decides whether the PDF must be rendered again. */
export interface RenderInput {
  readonly html: string;
  /** Form fields of /forms/chromium/convert/html, including the pinned PDF dates. */
  readonly fields: Readonly<Record<string, string>>;
}

export const sha256 = (data: string | Uint8Array): string =>
  createHash('sha256').update(data).digest('hex');

/** sha256 of the render input; key order is fixed by construction, so the hash is stable. */
export const inputHash = (input: RenderInput): string => sha256(JSON.stringify(input));

export function demoOf(spec: DemoSpec): { readonly input: RenderInput; readonly json: string } {
  const invoice = fixture(spec.fixture);
  const printed = printedTotals(computeTotals(invoice), spec.printedTaxOffset ?? 0);
  // Pinned to the issue date, like the release pipeline (packages/einvoice/src/gotenberg.ts).
  const pdfDate = `D:${invoice.issueDate.replaceAll('-', '')}000000Z`;
  const input: RenderInput = {
    html: renderInvoiceHtml(invoice, printed),
    fields: {
      paperWidth: '8.27',
      paperHeight: '11.7',
      marginTop: '0',
      marginBottom: '0',
      marginLeft: '0',
      marginRight: '0',
      printBackground: 'true',
      stages: JSON.stringify([{ op: 'set-metadata', creationDate: pdfDate, modDate: pdfDate }]),
    },
  };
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
  return { input, json: `${JSON.stringify(demo, null, 2)}\n` };
}

export type Manifest = Record<string, { readonly input: string; readonly pdf: string }>;

export interface GenerateOptions {
  /** apps/web, or a temporary copy in tests. */
  readonly root: string;
  /** Render every demo, even when its input is unchanged. */
  readonly force?: boolean;
  readonly render: (input: RenderInput) => Promise<Uint8Array>;
  readonly demos?: readonly DemoSpec[];
}

export interface GenerateReport {
  readonly rendered: readonly string[];
  readonly skipped: readonly string[];
  /** Files whose content changed (paths relative to root). */
  readonly written: readonly string[];
}

async function readOrUndefined(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path);
  } catch {
    return undefined;
  }
}

/** Writes only when the content differs, so an unchanged run leaves every file (and its mtime) alone. */
async function writeIfChanged(
  root: string,
  rel: string,
  data: string | Uint8Array,
  written: string[],
): Promise<void> {
  const path = join(root, rel);
  const before = await readOrUndefined(path);
  const next = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
  if (before?.equals(next)) return;
  await writeFile(path, next);
  written.push(rel);
}

export async function generate(options: GenerateOptions): Promise<GenerateReport> {
  const { root, force = false, render, demos = DEMOS } = options;
  await mkdir(join(root, 'public', 'demo'), { recursive: true });
  await mkdir(join(root, 'content', 'demo'), { recursive: true });
  const manifestRel = join('public', 'demo', 'manifest.json');
  const old = await readOrUndefined(join(root, manifestRel));
  const manifest: Manifest = old ? (JSON.parse(old.toString('utf8')) as Manifest) : {};
  const next: Manifest = {};
  const rendered: string[] = [];
  const skipped: string[] = [];
  const written: string[] = [];

  for (const spec of demos) {
    const { input, json } = demoOf(spec);
    const hash = inputHash(input);
    const pdfRel = join('public', 'demo', `${spec.id}.pdf`);
    const existing = await readOrUndefined(join(root, pdfRel));
    const known = manifest[spec.id];
    // Skip only if the input is the same AND the PDF on disk is the one we rendered for it.
    const unchanged =
      !force && known?.input === hash && existing !== undefined && sha256(existing) === known.pdf;
    if (unchanged) {
      skipped.push(spec.id);
      next[spec.id] = known;
    } else {
      const pdf = await render(input);
      await writeIfChanged(root, pdfRel, pdf, written);
      rendered.push(spec.id);
      next[spec.id] = { input: hash, pdf: sha256(pdf) };
    }
    await writeIfChanged(root, join('content', 'demo', `${spec.id}.json`), json, written);
  }
  await writeIfChanged(root, manifestRel, `${JSON.stringify(next, null, 2)}\n`, written);
  return { rendered, skipped, written };
}
