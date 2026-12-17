import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { MAX_CONTENT_PART_BYTES, parseXml, readOoxmlParts } from './ooxml.js';
import { buildZip, docxFile, xlsxFile } from './testing.js';

// The checks themselves are tested through the upload route in apps/web (validate.test.ts, every attack file).
// Here: the part reader that extraction uses, and the shared XML parser.

const wantDocument = (name: string) => name === 'word/document.xml';

describe('readOoxmlParts', () => {
  it('returns the requested parts of a valid DOCX, and only those', async () => {
    const result = await readOoxmlParts(
      docxFile(['Rechnung', [['Menge', 'Betrag']]]),
      wantDocument,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.type).toBe('docx');
    expect([...result.parts.keys()]).toEqual(['word/document.xml']);
    expect(result.parts.get('word/document.xml')).toContain('Menge');
  });

  it('reads the sheets and the shared strings of an XLSX', async () => {
    const result = await readOoxmlParts(xlsxFile([[['Menge', 2]]]), (n) => n.startsWith('xl/'));
    expect(result.ok && result.type).toBe('xlsx');
    if (!result.ok) return;
    // A requested relationship part is returned too, after its check (the sheet order needs it).
    expect([...result.parts.keys()].sort()).toEqual([
      'xl/_rels/workbook.xml.rels',
      'xl/sharedstrings.xml',
      'xl/workbook.xml',
      'xl/worksheets/sheet1.xml',
    ]);
  });

  it('runs the same checks as the upload: a macro part is refused even when not requested', async () => {
    const zip = buildZip([
      { name: '[Content_Types].xml', data: '<Types/>' },
      { name: 'word/document.xml', data: '<w:document/>' },
      { name: 'word/vbaProject.bin', data: 'x' },
    ]);
    expect(await readOoxmlParts(zip, wantDocument)).toEqual({ ok: false, code: 'ooxml_macro' });
  });

  it('caps a content part with its own code', async () => {
    // The same code path as the 16 MiB default, with a 1 KiB cap so the test stays fast on a busy runner. Random hex
    // compresses about 2:1, so the ratio check (zip_bomb) cannot fire first.
    const big = `<w:document>${randomBytes(1024).toString('hex')}</w:document>`;
    expect(await readOoxmlParts(docxFile([], big), wantDocument, 1024)).toEqual({
      ok: false,
      code: 'text_too_long',
    });
    expect((await readOoxmlParts(docxFile([], big), wantDocument)).ok).toBe(true);
  });

  it('refuses bytes that are not a ZIP', async () => {
    expect(await readOoxmlParts(Buffer.from('%PDF-1.7'), wantDocument)).toEqual({
      ok: false,
      code: 'zip_malformed',
    });
  });

  it('is deterministic: the same input gives the same bytes', () => {
    expect(docxFile(['a']).equals(docxFile(['a']))).toBe(true);
  });
});

describe('parseXml', () => {
  it('reports elements without prefix, text, and closing tags', () => {
    const events: string[] = [];
    const failure = parseXml('<w:p a="1"><w:t>Hallo &amp; Tschüss</w:t><w:br/></w:p>', {
      open: (name, attributes) =>
        events.push(`<${name}${attributes['a'] ? ` a=${attributes['a']}` : ''}>`),
      close: (name) => events.push(`</${name}>`),
      text: (text) => events.push(text),
    });
    expect(failure).toBeNull();
    expect(events).toEqual(['<p a=1>', '<t>', 'Hallo & Tschüss', '</t>', '<br>', '</br>', '</p>']);
  });

  it('refuses any DOCTYPE (XXE, billion laughs) and stops calling handlers', () => {
    const texts: string[] = [];
    const xml = '<!DOCTYPE d [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;">]><d>&b;</d>';
    expect(parseXml(xml, { text: (t) => texts.push(t) })).toBe('ooxml_doctype');
    expect(texts.join('')).not.toContain('aaaaa');
  });

  it('reports malformed XML', () => {
    expect(parseXml('<a><b></a>', {})).toBe('zip_malformed');
  });
});
