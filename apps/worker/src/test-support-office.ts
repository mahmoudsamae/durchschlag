import { crc32, deflateRawSync } from 'node:zlib';

// Minimal DOCX, XLSX and PDF files for the services tests (fictitious content). Generated, never committed. The web
// app has a fuller writer for attack files (apps/web/lib/intake/test-support/files.ts); this one only needs valid
// files for the converter.

function zip(entries: ReadonlyArray<readonly [name: string, data: string]>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [n, d] of entries) {
    const name = Buffer.from(n, 'utf8');
    const data = Buffer.from(d, 'utf8');
    const body = deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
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

const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const types = (overrides: string) =>
  `${DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  `<Default Extension="xml" ContentType="application/xml"/>${overrides}</Types>`;
const rels = (target: string, type = 'officeDocument') =>
  `${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="${REL}/${type}" Target="${target}"/></Relationships>`;

export function sampleDocx(): Buffer {
  const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  return zip([
    [
      '[Content_Types].xml',
      types(
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
      ),
    ],
    ['_rels/.rels', rels('word/document.xml')],
    [
      'word/document.xml',
      `${DECL}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
        p('Bäckerei Muster GmbH, Musterstraße 1, 93047 Regensburg') +
        p('Rechnung RE-2026-0001 vom 14.12.2026') +
        p('20 x Roggenbrot 1 kg à 4,50 EUR = 90,00 EUR') +
        p('Umsatzsteuer 7 %: 6,30 EUR, Gesamtbetrag 96,30 EUR') +
        '</w:body></w:document>',
    ],
  ]);
}

export function sampleXlsx(): Buffer {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const cell = (ref: string, text: string) =>
    `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
  return zip([
    [
      '[Content_Types].xml',
      types(
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
      ),
    ],
    ['_rels/.rels', rels('xl/workbook.xml')],
    [
      'xl/workbook.xml',
      `${DECL}<workbook xmlns="${ns}" xmlns:r="${REL}"><sheets><sheet name="Rechnung" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ],
    ['xl/_rels/workbook.xml.rels', rels('worksheets/sheet1.xml', 'worksheet')],
    [
      'xl/worksheets/sheet1.xml',
      `${DECL}<worksheet xmlns="${ns}"><sheetData>` +
        `<row r="1">${cell('A1', 'Fliesen Beispiel GmbH')}</row>` +
        `<row r="2">${cell('A2', 'Rechnung RE-2026-0002')}</row>` +
        `<row r="3">${cell('A3', 'Fliesen verlegen')}<c r="B3"><v>256.3</v></c></row>` +
        '</sheetData></worksheet>',
    ],
  ]);
}

/** A valid PDF with `pages` empty A4 pages. */
export function samplePdf(pages = 1): Buffer {
  const kids = Array.from({ length: pages }, (_, i) => `${String(i + 3)} 0 R`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${String(pages)} >>`,
    ...Array.from(
      { length: pages },
      () => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>',
    ),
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
  out += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
