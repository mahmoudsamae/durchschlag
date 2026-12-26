import { parseIncomingXml, readIncomingInvoice } from '@durchschlag/einvoice';
import { incomingXml, SUPPLIER_IBAN } from '@durchschlag/einvoice/testing';
import { describe, expect, it } from 'vitest';

import { incomingXmlLines, MAX_XML_LINES } from './xml-lines';

describe('the received XML as lines', () => {
  it.each(['CII', 'UBL'] as const)(
    '%s: each field points at the line with its value',
    async (format) => {
      const parsed = parseIncomingXml(Buffer.from(await incomingXml(format)));
      if (!parsed.ok) throw new Error(parsed.code);
      const invoice = readIncomingInvoice(parsed);
      const { lines, truncated } = incomingXmlLines(parsed.text, invoice.sources);
      expect(truncated).toBe(false);
      const line = (path: string) => lines.find((l) => l.paths.includes(path));
      expect(line('accounts[0].iban')).toMatchObject({ bt: 'BT-84' });
      expect(line('accounts[0].iban')?.text).toContain(`>${SUPPLIER_IBAN}<`);
      expect(line('number')?.text).toContain('>MW-2026-0417<');
      expect(line('totals.payable')?.text).toContain(`>${invoice.totals.payable ?? ''}<`);
    },
  );

  it('keeps comments, CDATA and attributes with ">" as received, and stops at its limit', () => {
    const xml = `<?xml version="1.0"?><a x="1>0"><!-- <b> --><c><![CDATA[<d>]]></c><e/></a>`;
    expect(incomingXmlLines(xml, { one: 1, two: 2 }).lines.map((l) => [l.text, l.paths])).toEqual([
      ['<?xml version="1.0"?>', []],
      ['<a x="1>0">', []],
      ['<!-- <b> -->', []],
      ['<c><![CDATA[<d>]]></c>', ['one']],
      ['<e/>', ['two']],
      ['</a>', []],
    ]);
    const long = `<a>${'<b/>'.repeat(MAX_XML_LINES + 5)}</a>`;
    expect(incomingXmlLines(long, {})).toMatchObject({ truncated: true });
  });
});
