import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

// Test files are generated, never committed (no binaries in the repository). A tiny ZIP writer gives full control
// over the headers, so malformed archives (lying sizes, `../` names, encryption flags) are easy to build.

export interface ZipEntrySpec {
  readonly name: string | Buffer;
  readonly data: string | Buffer;
  /** 0 = stored, 8 = deflated (default). */
  readonly method?: 0 | 8;
  /** General purpose bit flag; bit 0 = encrypted. */
  readonly flags?: number;
  /** Uncompressed size written in the headers, if it should lie. */
  readonly declaredSize?: number;
}

export function buildZip(entries: readonly ZipEntrySpec[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.isBuffer(e.name) ? e.name : Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, 'utf8');
    const method = e.method ?? 8;
    const body = method === 8 ? deflateRawSync(data) : data;
    const crc = crc32(data);
    const size = e.declaredSize ?? data.length;
    const flags = (e.flags ?? 0) | 0x0800; // UTF-8 names

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export const contentTypes = (overrides: string) =>
  `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  `<Default Extension="xml" ContentType="application/xml"/>${overrides}</Types>`;

export const relationships = (items: string) =>
  `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`;

export const relationship = (id: string, type: string, target: string, external = false) =>
  `<Relationship Id="${id}" Type="${type.startsWith('http') ? type : `${REL}/${type}`}" Target="${target}"${external ? ' TargetMode="External"' : ''}/>`;

/** A minimal, valid DOCX (fictitious content). `documentRels` adds relationships of word/document.xml. */
export function docxEntries(
  options: { documentRels?: string; extra?: ZipEntrySpec[] } = {},
): ZipEntrySpec[] {
  return [
    {
      name: '[Content_Types].xml',
      data: contentTypes(
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
      ),
    },
    {
      name: '_rels/.rels',
      data: relationships(relationship('rId1', 'officeDocument', 'word/document.xml')),
    },
    {
      name: 'word/document.xml',
      data:
        `${XML_DECL}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
        '<w:p><w:r><w:t>Rechnung RE-2026-0001</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>Bäckerei Muster GmbH, Musterstraße 1, 93047 Regensburg</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>20 x Roggenbrot 1 kg à 4,50 EUR, netto 90,00 EUR, USt 7 % 6,30 EUR, brutto 96,30 EUR</w:t></w:r></w:p>' +
        '</w:body></w:document>',
    },
    { name: 'word/_rels/document.xml.rels', data: relationships(options.documentRels ?? '') },
    ...(options.extra ?? []),
  ];
}

/** A minimal, valid XLSX (fictitious content). */
export function xlsxEntries(options: { extra?: ZipEntrySpec[] } = {}): ZipEntrySpec[] {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  return [
    {
      name: '[Content_Types].xml',
      data: contentTypes(
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
      ),
    },
    {
      name: '_rels/.rels',
      data: relationships(relationship('rId1', 'officeDocument', 'xl/workbook.xml')),
    },
    {
      name: 'xl/workbook.xml',
      data: `${XML_DECL}<workbook xmlns="${ns}" xmlns:r="${REL}"><sheets><sheet name="Rechnung" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: relationships(relationship('rId1', 'worksheet', 'worksheets/sheet1.xml')),
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data:
        `${XML_DECL}<worksheet xmlns="${ns}"><sheetData>` +
        '<row r="1"><c r="A1" t="inlineStr"><is><t>Rechnung RE-2026-0002</t></is></c></row>' +
        '<row r="2"><c r="A2" t="inlineStr"><is><t>Fliesen Beispiel GmbH</t></is></c><c r="B2"><v>256.3</v></c></row>' +
        '</sheetData></worksheet>',
    },
    ...(options.extra ?? []),
  ];
}

/** A small valid PDF; `extra` goes into the catalog, `trailer` into the trailer dictionary. */
export function pdfBytes(options: { extra?: string; trailer?: string } = {}): Buffer {
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${options.extra ?? ''}>>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>',
  ];
  let out = '%PDF-1.7\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(out.length);
    out += `${String(i + 1)} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R ${options.trailer ?? ''}>>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** An OLE compound file header followed by the name of the stream encrypted OOXML files carry. */
export function encryptedOoxmlBytes(): Buffer {
  const header = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  return Buffer.concat([
    header,
    Buffer.alloc(504),
    Buffer.from('EncryptionInfo\0EncryptedPackage', 'utf16le'),
  ]);
}

/** A temporary directory for one test file; `cleanup` removes it. */
export function tempFiles(): { write(name: string, bytes: Buffer): string; cleanup(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'durchschlag-intake-'));
  return {
    write(name, bytes) {
      const path = join(dir, name);
      writeFileSync(path, bytes);
      return path;
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
