import { describe, expect, it } from 'vitest';

import { FORMAT_SPECS } from './formats.js';
import { buildEInvoice, localServices } from './pipeline.js';
import {
  FIXTURE_FORMATS,
  FIXTURE_NAMES,
  fixture,
  SELLER_CONTACT,
} from './test-support/fixtures.js';
import { readGolden } from './test-support/golden.js';
import { embeddedInvoiceXml, maskDocumentId, pdfInfo } from './test-support/pdf.js';

// Every fixture through the REAL services (compose.yaml): KoSIT, Gotenberg, Mustang wrapper. Needs the stack:
//   wsl docker compose up -d --wait kosit mustang gotenberg
//   pnpm --filter @durchschlag/einvoice test:services

const services = localServices();
const options = { services, sellerContact: SELLER_CONTACT };
const rows: string[] = [];

describe.each(FIXTURE_NAMES)('%s', (name) => {
  it.each(FIXTURE_FORMATS[name])(
    '%s: KoSIT accepts the golden XML (and Mustang the PDF)',
    async (format) => {
      const r = await buildEInvoice(fixture(name), format, options);
      if (!r.ok) throw new Error(JSON.stringify({ ...r.error, report: undefined }));
      const { xml, pdf, reports } = r.value;

      expect(Buffer.from(xml.bytes).toString('utf8')).toBe(readGolden(`${name}.${format}.xml`));
      expect(reports.kosit.accepted).toBe(true);
      expect(reports.kosit.scenario).toBe(FORMAT_SPECS[format].kositScenario);
      const kositErrors = reports.kosit.findings.filter((f) => f.level === 'error');
      expect(kositErrors).toEqual([]);

      let mustangNote = 'n/a (XML only)';
      let pdfNote = '';
      if (format === 'zugferd') {
        if (pdf === undefined || reports.mustang === undefined) throw new Error('missing PDF');
        // The embedded factur-x.xml is byte for byte the golden XML that KoSIT accepted.
        expect(embeddedInvoiceXml(pdf.bytes)?.toString('utf8')).toBe(
          readGolden(`${name}.zugferd.xml`),
        );
        const info = pdfInfo(pdf.bytes);
        expect(info).toMatchObject({
          pdfaPart: '3',
          pdfaConformance: 'B',
          facturxFile: 'factur-x.xml',
          facturxLevel: 'EN 16931',
          afRelationship: 'Alternative',
        });
        expect(info.creationDate).toBe(`D:${fixture(name).issueDate.replaceAll('-', '')}000000Z`);
        expect(reports.mustang.pdfaProfile).toBe('PDF/A-3b');
        mustangNote = `valid, ${String(reports.mustang.pdfaProfile)}, xml valid; ${
          reports.mustang.findings.map((f) => `${f.level} ${f.id}`).join(', ') || 'no findings'
        }`;
        pdfNote = `${String(pdf.bytes.byteLength)} B, sha256 ${pdf.sha256.slice(0, 12)}…`;
      }
      rows.push(
        `| ${name} | ${format} | accepted, "${String(reports.kosit.scenario)}", ${String(
          reports.kosit.findings.length,
        )} findings | ${mustangNote} | ${pdfNote} |`,
      );
    },
  );
});

describe('determinism', () => {
  it('renders the same PDF twice, except for the trailer /ID that Gotenberg generates per render', async () => {
    const a = await buildEInvoice(fixture('spike-mixed-vat'), 'zugferd', options);
    const b = await buildEInvoice(fixture('spike-mixed-vat'), 'zugferd', options);
    if (!a.ok || !b.ok || a.value.pdf === undefined || b.value.pdf === undefined) {
      throw new Error('build failed');
    }
    expect(a.value.xml.sha256).toBe(b.value.xml.sha256);
    expect(maskDocumentId(a.value.pdf.bytes)).toBe(maskDocumentId(b.value.pdf.bytes));
    rows.push(`determinism: xml ${a.value.xml.sha256}; pdf equal except /ID`);
  });

  it('prints the evidence table', () => {
    console.log(
      ['| Fixture | Format | KoSIT | Mustang | PDF |', '|---|---|---|---|---|', ...rows].join('\n'),
    );
  });
});
