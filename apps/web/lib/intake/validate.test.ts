import { randomBytes } from 'node:crypto';

import { INTAKE_LIMITS, INTAKE_MIME, type IntakeErrorCode } from '@durchschlag/core';
import { safeHyperlink, unsafeEntryName } from '@durchschlag/ooxml';
import { afterAll, describe, expect, it } from 'vitest';

import { PdfNameScanner } from './pdf';
import {
  buildZip,
  docxEntries,
  encryptedOoxmlBytes,
  pdfBytes,
  relationship,
  relationships,
  tempFiles,
  xlsxEntries,
  type ZipEntrySpec,
} from './test-support/files';
import { validateUpload } from './validate';

// Safe intake (ADR-0013, security T1): every attack file is generated here and must be rejected with its exact code.
const files = tempFiles();
afterAll(() => {
  files.cleanup();
});

let n = 0;
async function verdict(bytes: Buffer, size = bytes.length) {
  return validateUpload(files.write(`f${String(++n)}`, bytes), size);
}
async function code(bytes: Buffer): Promise<IntakeErrorCode | 'accepted'> {
  const v = await verdict(bytes);
  return v.ok ? 'accepted' : v.code;
}
const zip = (entries: ZipEntrySpec[]) => buildZip(entries);

describe('happy paths', () => {
  it('accepts a DOCX, an XLSX and a PDF, typed by content', async () => {
    expect(await verdict(zip(docxEntries()))).toEqual({
      ok: true,
      type: 'docx',
      mime: INTAKE_MIME.docx,
      activeContent: false,
    });
    expect(await verdict(zip(xlsxEntries()))).toMatchObject({ ok: true, type: 'xlsx' });
    expect(await verdict(pdfBytes())).toEqual({
      ok: true,
      type: 'pdf',
      mime: INTAKE_MIME.pdf,
      activeContent: false,
    });
  });

  it('accepts hyperlinks to http, https and mailto', async () => {
    const rels = ['http://example.org/a', 'https://example.org/b', 'mailto:info@example.org']
      .map((t, i) => relationship(`rId${String(i + 9)}`, 'hyperlink', t, true))
      .join('');
    expect(await code(zip(docxEntries({ documentRels: rels })))).toBe('accepted');
  });
});

describe('size and type', () => {
  it('empty file', async () => {
    expect(await code(Buffer.alloc(0))).toBe('file_empty');
  });

  it('oversized upload (the stream wrote more than the limit)', async () => {
    const v = await verdict(pdfBytes(), INTAKE_LIMITS.maxUploadBytes + 1);
    expect(v).toEqual({ ok: false, code: 'file_too_large' });
  });

  it('an .exe renamed to .pdf (MZ header): the name is never looked at', async () => {
    const exe = Buffer.concat([Buffer.from('MZ\x90\x00', 'latin1'), Buffer.alloc(200)]);
    expect(await code(exe)).toBe('type_not_allowed');
  });

  it('text that claims to be a PDF later in the file', async () => {
    expect(await code(Buffer.from('hello %PDF-1.7\n%%EOF'))).toBe('type_not_allowed');
  });
});

describe('OOXML attacks', () => {
  it('zip bomb by ratio: 20 MB of zeros in one small entry', async () => {
    const bomb = docxEntries({
      extra: [{ name: 'word/media/image1.bin', data: Buffer.alloc(20 * 1024 * 1024) }],
    });
    expect(await code(zip(bomb))).toBe('zip_bomb');
  });

  it('zip bomb with a lying size header: caught while inflating', async () => {
    const lying = docxEntries({
      extra: [
        { name: 'word/media/image1.bin', data: Buffer.alloc(600 * 1024, 7), declaredSize: 100 },
      ],
    });
    expect(await code(zip(lying))).toBe('zip_bomb');
  });

  it('declared total above the limit, each entry below the ratio limit', async () => {
    // Incompressible 110 KB declared as 10 MB: ratio about 93 (allowed), six of them declare 60 MB (> 50 MB).
    const big = docxEntries({
      extra: Array.from({ length: 6 }, (_, i) => ({
        name: `word/media/p${String(i)}.bin`,
        data: randomBytes(110 * 1024),
        declaredSize: 10 * 1024 * 1024,
      })),
    });
    expect(await code(zip(big))).toBe('zip_bomb');
  });

  it('too many entries', async () => {
    const many = docxEntries({
      extra: Array.from({ length: INTAKE_LIMITS.maxZipEntries }, (_, i) => ({
        name: `word/media/e${String(i)}.xml`,
        data: '<a/>',
      })),
    });
    expect(await code(zip(many))).toBe('zip_too_many_entries');
  });

  it.each([
    ['../ path', '../evil.xml'],
    ['nested ../', 'word/../../evil.xml'],
    ['absolute path', '/etc/passwd'],
    ['drive letter', 'C:/Windows/evil.xml'],
    ['backslash', 'word\\..\\evil.xml'],
  ])('path traversal: %s', async (_label, name) => {
    expect(await code(zip(docxEntries({ extra: [{ name, data: '<a/>' }] })))).toBe(
      'zip_path_traversal',
    );
  });

  it('macro part (vbaProject.bin)', async () => {
    const macro = docxEntries({
      extra: [{ name: 'word/vbaProject.bin', data: Buffer.from([1, 2, 3]) }],
    });
    expect(await code(zip(macro))).toBe('ooxml_macro');
  });

  it('macro content type (docm main part renamed to .docx)', async () => {
    const entries = docxEntries();
    entries[0] = {
      name: '[Content_Types].xml',
      data:
        entries[0]?.data
          .toString()
          .replace('document.main+xml', 'document.macroEnabled.main+xml') ?? '',
    };
    expect(await code(zip(entries))).toBe('ooxml_macro');
  });

  it('external template relationship (remote template injection)', async () => {
    const entries = docxEntries({
      extra: [
        {
          name: 'word/_rels/settings.xml.rels',
          data: relationships(
            relationship('rId1', 'attachedTemplate', 'http://attacker.example/t.dotm', true),
          ),
        },
      ],
    });
    expect(await code(zip(entries))).toBe('ooxml_external_relationship');
  });

  it('other external relationship types (image, OLE object)', async () => {
    for (const type of ['image', 'oleObject']) {
      const rels = relationship('rId7', type, 'https://example.org/x', true);
      expect(await code(zip(docxEntries({ documentRels: rels }))), type).toBe(
        'ooxml_external_relationship',
      );
    }
  });

  it.each([
    ['file:', 'file:///C:/Users/Public/x.docx'],
    ['FILE: upper case', 'FILE://server/share/x'],
    ['UNC path', '\\\\attacker.example\\share\\x'],
    ['smb:', 'smb://attacker.example/share'],
    ['javascript:', 'javascript:alert(1)'],
    ['relative', 'x.docx'],
    ['leading space', ' https://example.org'],
  ])('hyperlink with an unsafe target: %s', async (_label, target) => {
    const rels = relationship('rId9', 'hyperlink', target, true);
    expect(await code(zip(docxEntries({ documentRels: rels })))).toBe('ooxml_unsafe_hyperlink');
  });

  it('encrypted OOXML (OLE container with EncryptedPackage)', async () => {
    expect(await code(encryptedOoxmlBytes())).toBe('ooxml_encrypted');
  });

  it('a legacy OLE file without encryption (.doc/.xls) is not accepted', async () => {
    const cfb = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.alloc(1024),
    ]);
    expect(await code(cfb)).toBe('type_not_allowed');
  });

  it('a ZIP entry with the encryption flag', async () => {
    const entries = docxEntries({ extra: [{ name: 'word/secret.xml', data: '<a/>', flags: 1 }] });
    expect(await code(zip(entries))).toBe('ooxml_encrypted');
  });

  it('DOCTYPE in a relationships part (XXE)', async () => {
    const xxe =
      '<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>';
    expect(
      await code(zip(docxEntries({ extra: [{ name: 'word/_rels/x.xml.rels', data: xxe }] }))),
    ).toBe('ooxml_doctype');
  });

  it('a ZIP without the required parts', async () => {
    expect(await code(zip([{ name: 'readme.txt', data: 'hi' }]))).toBe('ooxml_missing_part');
    const noMain = docxEntries().filter((e) => e.name !== 'word/document.xml');
    expect(await code(zip(noMain))).toBe('ooxml_missing_part');
  });

  it('a broken ZIP and duplicate entry names', async () => {
    expect(await code(Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(100)]))).toBe(
      'zip_malformed',
    );
    expect(
      await code(zip(docxEntries({ extra: [{ name: 'word/document.xml', data: '<x/>' }] }))),
    ).toBe('zip_malformed');
  });
});

describe('PDF', () => {
  it('encrypted PDF', async () => {
    expect(await code(pdfBytes({ trailer: '/Encrypt 4 0 R /ID [<00> <00>]' }))).toBe(
      'pdf_encrypted',
    );
  });

  it('encrypted PDF with a hex-escaped name (/Encr#79pt)', async () => {
    expect(await code(pdfBytes({ trailer: '/Encr#79pt 4 0 R' }))).toBe('pdf_encrypted');
  });

  it('JavaScript and OpenAction are flagged, not rejected', async () => {
    const v = await verdict(
      pdfBytes({ extra: '/OpenAction << /S /JavaScript /JS (app.alert(1)) >>' }),
    );
    expect(v).toMatchObject({ ok: true, type: 'pdf', activeContent: true });
  });

  it('a bad header version or a missing end marker', async () => {
    expect(await code(Buffer.from('%PDF-9.9\n%%EOF\n'))).toBe('pdf_malformed');
    expect(await code(pdfBytes().subarray(0, -7))).toBe('pdf_malformed');
  });

  it('the name scanner keeps its state across chunk boundaries', () => {
    const s = new PdfNameScanner();
    s.write(Buffer.from('<< /Enc'));
    s.write(Buffer.from('r#7'));
    s.write(Buffer.from('9pt 4 0 R >>'));
    s.close();
    expect([...s.names]).toEqual(['Encrypt']);
  });
});

describe('helpers', () => {
  it('unsafeEntryName', () => {
    expect(unsafeEntryName('word/document.xml')).toBe(false);
    expect(unsafeEntryName('word/..x/a.xml')).toBe(false); // ".." only as a whole segment
    expect(unsafeEntryName('a\u0000b')).toBe(true);
    expect(unsafeEntryName('')).toBe(true);
  });

  it('safeHyperlink', () => {
    expect(safeHyperlink('https://example.org')).toBe(true);
    expect(safeHyperlink('http:/x')).toBe(false);
    expect(safeHyperlink('mailto:a@example.org')).toBe(true);
    expect(safeHyperlink('https://example.org/a b')).toBe(false);
  });
});
