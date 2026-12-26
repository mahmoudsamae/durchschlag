import { describe, expect, it } from 'vitest';

import { parseIncomingXml } from './decode.js';

const CII = 'urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100';
const cii = (body = '', declaration = '<?xml version="1.0" encoding="UTF-8"?>') =>
  `${declaration}<rsm:CrossIndustryInvoice xmlns:rsm="${CII}">${body}</rsm:CrossIndustryInvoice>`;
const code = (input: string | Buffer) => {
  const result = parseIncomingXml(Buffer.from(input));
  return result.ok ? result.kind : result.code;
};

describe('the XML of a received invoice', () => {
  it('knows the three roots by namespace, not by name', () => {
    expect(code(cii())).toBe('cii');
    for (const [name, kind] of [
      ['Invoice', 'ubl-invoice'],
      ['CreditNote', 'ubl-credit-note'],
    ] as const) {
      expect(
        code(`<${name} xmlns="urn:oasis:names:specification:ubl:schema:xsd:${name}-2"/>`),
      ).toBe(kind);
    }
    expect(code('<Invoice/>')).toBe('not_an_invoice');
    expect(code('<html xmlns="http://www.w3.org/1999/xhtml"/>')).toBe('not_an_invoice');
  });

  it('refuses every document type declaration: external entity (XXE)', () => {
    const xxe = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]>
      <rsm:CrossIndustryInvoice xmlns:rsm="${CII}"><a>&x;</a></rsm:CrossIndustryInvoice>`;
    expect(code(xxe)).toBe('xml_doctype');
    expect(code(`<!DOCTYPE r SYSTEM "http://127.0.0.1:9/evil.dtd"><r/>`)).toBe('xml_doctype');
  });

  it('refuses every document type declaration: billion laughs', () => {
    const levels = Array.from(
      { length: 9 },
      (_, i) => `<!ENTITY l${String(i + 1)} "${`&l${String(i)};`.repeat(10)}">`,
    ).join('');
    const bomb = `<!DOCTYPE r [<!ENTITY l0 "lol">${levels}]><r>&l9;</r>`;
    expect(code(bomb)).toBe('xml_doctype');
  });

  it('refuses too deep, too large, broken and unknown entities', () => {
    expect(code(cii('<a>'.repeat(100) + '</a>'.repeat(100)))).toBe('xml_malformed');
    expect(code(cii('<a/>'.repeat(200_001)))).toBe('xml_malformed');
    expect(code(cii('<a>'))).toBe('xml_malformed');
    expect(code(cii('<a>&nbsp;</a>'))).toBe('xml_malformed');
    expect(code(Buffer.alloc(5 * 1024 * 1024 + 1, 0x20))).toBe('attachment_too_large');
  });

  it('reads the declared encodings and no others', () => {
    const text = cii('<a>Müller €</a>', '<?xml version="1.0" encoding="UTF-8"?>');
    const read = (bytes: Buffer) => {
      const result = parseIncomingXml(bytes);
      return result.ok ? result.root.children[0]?.text : result.code;
    };
    expect(read(Buffer.from(text))).toBe('Müller €');
    expect(read(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]))).toBe(
      'Müller €',
    );
    expect(
      read(
        Buffer.concat([
          Buffer.from([0xff, 0xfe]),
          Buffer.from(text.replace('UTF-8', 'UTF-16'), 'utf16le'),
        ]),
      ),
    ).toBe('Müller €');
    expect(read(Buffer.from(cii('<a>Müller</a>').replace('UTF-8', 'ISO-8859-1'), 'latin1'))).toBe(
      'Müller',
    );
    const euro = Buffer.from(cii('<a>X</a>').replace('UTF-8', 'ISO-8859-15'), 'latin1');
    euro[euro.indexOf('>X<') + 1] = 0xa4;
    expect(read(euro)).toBe('€');
    // Latin-1 bytes that claim to be UTF-8, an encoding we do not read, and UTF-16 without a BOM.
    expect(read(Buffer.from(cii('<a>Müller</a>'), 'latin1'))).toBe('xml_encoding');
    expect(read(Buffer.from(cii().replace('UTF-8', 'Shift_JIS')))).toBe('xml_encoding');
    expect(read(Buffer.from(cii().replace('UTF-8', 'UTF-7')))).toBe('xml_encoding');
  });
});
