import {
  buildInvoice,
  type Invoice,
  InvoiceDraftSchema,
  TenantMasterDataSchema,
} from '@durchschlag/core';
import {
  buildEInvoice,
  EINVOICE_FORMATS,
  FORMAT_SPECS,
  localServices,
} from '@durchschlag/einvoice';
import { describe, expect, it } from 'vitest';

// What the render job produces, against the REAL KoSIT validator, Gotenberg and Mustang of compose.yaml: a finalized
// invoice and its correction (381), both formats, with the real numbers. Needs the stack:
// `wsl docker compose --profile dev up -d --wait`. Runs in the services workflow; prints what docs/evidence.md records:
// the KoSIT verdict and scenario per file, and how long each build took. Also proves that the placeholder of a draft
// never appears in a file of a finalized invoice (the XML text and the text of the PDF).

const services = localServices({ timeoutMs: 60_000 });

const MASTER = TenantMasterDataSchema.parse({
  seller: {
    name: 'Muster Bäckerei GmbH',
    address: { street: 'Beispielallee 7', postalCode: '93047', city: 'Regensburg', country: 'DE' },
    vatId: 'DE123456788',
    email: 'rechnung@muster.example',
  },
  contact: { name: 'Erika Beispiel', phone: '+49 941 123456', email: 'rechnung@muster.example' },
  payment: { meansCode: '58', iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' },
});

const ORIGINAL = InvoiceDraftSchema.parse({
  documentType: '380',
  issueDate: '2026-12-01',
  dueDate: '2026-12-15',
  delivery: { date: '2026-11-30' },
  buyerReference: 'K-1042',
  buyer: {
    name: 'Café Beispiel GmbH',
    vatId: 'DE987654328',
    email: 'einkauf@cafe-beispiel.example',
    address: { street: 'Beispielweg 2', postalCode: '93049', city: 'Regensburg', country: 'DE' },
  },
  lines: [
    {
      id: '1',
      name: 'Roggenbrot 1 kg',
      quantity: '20',
      unitCode: 'H87',
      unitPrice: '4.50',
      vat: { category: 'S', rate: '7' },
    },
    {
      id: '2',
      name: 'Lieferung',
      quantity: '1',
      unitCode: 'C62',
      unitPrice: '10.00',
      vat: { category: 'S', rate: '19' },
    },
  ],
});
const CORRECTION = InvoiceDraftSchema.parse({
  ...ORIGINAL,
  documentType: '381',
  issueDate: '2026-12-18',
  dueDate: '2027-01-01',
  precedingInvoice: { number: 'RE-2026-0001', issueDate: '2026-12-01' },
});

const CASES: readonly [string, Invoice][] = [
  ['invoice RE-2026-0001', { ...buildInvoice(ORIGINAL, MASTER), number: 'RE-2026-0001' }],
  ['correction RK-2026-0001', { ...buildInvoice(CORRECTION, MASTER), number: 'RK-2026-0001' }],
  ['draft ENTWURF (the validation job)', { ...buildInvoice(ORIGINAL, MASTER), number: 'ENTWURF' }],
];

/** The text of a PDF, page by page, with the same reader the worker uses for uploads. */
async function pdfText(bytes: Uint8Array): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
  let text = '';
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    text +=
      (await page.getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join(' ') + '\n';
  }
  return text;
}

describe.each(CASES)('%s', (label, invoice) => {
  it.each(EINVOICE_FORMATS)(
    'builds %s: KoSIT accepts it, in the scenario of the format',
    async (format) => {
      const started = performance.now();
      const built = await buildEInvoice(invoice, format, {
        services,
        ...(MASTER.contact ? { sellerContact: MASTER.contact } : {}),
      });
      const ms = Math.round(performance.now() - started);
      if (!built.ok)
        throw new Error(`${label} ${format}: ${JSON.stringify(built.error).slice(0, 600)}`);
      const { kosit, mustang } = built.value.reports;
      console.log(
        `[services] ${label} | ${format} | KoSIT accepted=${String(kosit.accepted)} scenario="${String(kosit.scenario)}" ` +
          `errors=${String(kosit.findings.filter((f) => f.level === 'error').length)} ` +
          `warnings=${String(kosit.findings.filter((f) => f.level !== 'error').length)} | ` +
          `Mustang=${mustang ? `valid=${String(mustang.valid)} pdfa=${String(mustang.pdfaCompliant)} xml=${String(mustang.xmlValid)}` : 'n/a'} | xml ${String(built.value.xml.bytes.length)} B ` +
          `sha256 ${built.value.xml.sha256.slice(0, 12)} | pdf ${String(built.value.pdf?.bytes.length ?? 0)} B | ${String(ms)} ms`,
      );
      expect(kosit.accepted).toBe(true);
      if (format === 'zugferd')
        expect(mustang).toMatchObject({ valid: true, pdfaCompliant: true, xmlValid: true });
      expect(kosit.scenario).toBe(FORMAT_SPECS[format].kositScenario);
      expect(built.value.xml.bytes.length).toBeGreaterThan(0);

      const xml = new TextDecoder().decode(built.value.xml.bytes);
      expect(xml).toContain(`<ram:ID>${invoice.number ?? ''}</ram:ID>`);
      expect(xml).toContain(FORMAT_SPECS[format].customizationId);
      expect(xml).toContain(`<ram:TypeCode>${invoice.documentType}</ram:TypeCode>`);
      if (invoice.documentType === '381') expect(xml).toContain('RE-2026-0001');
      if (invoice.number !== 'ENTWURF') expect(xml).not.toContain('ENTWURF');

      if (format === 'zugferd') {
        expect(built.value.pdf).toBeDefined();
        const text = await pdfText(built.value.pdf?.bytes ?? new Uint8Array());
        expect(text).toContain(invoice.number ?? '');
        if (invoice.number !== 'ENTWURF') expect(text).not.toContain('ENTWURF');
        // Never "Gutschrift" on a correction (§ 14 Abs. 2 Satz 5 UStG).
        expect(text).not.toContain('Gutschrift');
        if (invoice.documentType === '381') expect(text).toContain('Rechnungskorrektur');
      }
    },
    120_000,
  );
});
