import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { type PdfAttachment, pdfFile } from '../testing/pdf-writer.js';
import { readPdfInvoiceXml } from './pdf-attachments.js';

// Runs the COMPILED child (the test script builds first), as production does.
const script = fileURLToPath(
  new URL('../../dist/extract/pdf-attachments-child.js', import.meta.url),
);
const XML = Buffer.from('<?xml version="1.0"?><a>Grüße</a>');
const file = (name: string, data: Buffer = XML, compress = false): PdfAttachment => ({
  name,
  data,
  compress,
});
const read = async (attachments: PdfAttachment[]) =>
  readPdfInvoiceXml(pdfFile([{ texts: [] }], { attachments }), { script });

describe('the invoice XML of a PDF', () => {
  it('takes the one attachment with a standard name, byte for byte', async () => {
    for (const name of ['factur-x.xml', 'ZUGFeRD-invoice.xml', 'xrechnung.xml']) {
      const result = await read([file(name, XML, true)]);
      expect(result).toMatchObject({ ok: true, name: name.toLowerCase(), otherXml: 0 });
      if (result.ok) expect(Buffer.from(result.xml).equals(XML)).toBe(true);
    }
  });

  it('uses the standard name among several XML files and says that there are more', async () => {
    expect(await read([file('anhang.xml'), file('factur-x.xml'), file('a.csv')])).toMatchObject({
      ok: true,
      name: 'factur-x.xml',
      otherXml: 1,
    });
  });

  it('refuses two invoices, a wrong name, no XML and no attachment', async () => {
    expect(await read([file('factur-x.xml'), file('xrechnung.xml')])).toEqual({
      ok: false,
      code: 'pdf_two_invoices',
    });
    expect(await read([file('rechnung.xml')])).toEqual({ ok: false, code: 'pdf_attachment_name' });
    expect(await read([file('factur-x.xml.pdf')])).toEqual({ ok: false, code: 'pdf_no_xml' });
    expect(await read([])).toEqual({ ok: false, code: 'pdf_no_xml' });
  });

  it('refuses an attachment over the limit, and a compression bomb without running out of memory', async () => {
    expect(
      await read([file('factur-x.xml', Buffer.alloc(5 * 1024 * 1024 + 1, 0x20), true)]),
    ).toEqual({ ok: false, code: 'attachment_too_large' });
    // 2 GiB of zeros in about 2 MiB of PDF.
    const bomb = await read([{ name: 'factur-x.xml', data: Buffer.alloc(0), bombMiB: 2048 }]);
    // The memory watchdog kills the child.
    expect(bomb).toEqual({ ok: false, code: 'pdf_unreadable' });
  }, 60_000);

  it('answers with a code for a file that is not a PDF', async () => {
    expect(await readPdfInvoiceXml(Buffer.from('%PDF-1.7 nonsense'), { script })).toEqual({
      ok: false,
      code: 'pdf_unreadable',
    });
  });
});
