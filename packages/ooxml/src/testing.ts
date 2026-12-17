import { crc32, deflateRawSync } from 'node:zlib';

// Writers for test files and eval fixtures (`@durchschlag/ooxml/testing`, never imported by production code). The
// output is deterministic: no timestamps (DOS time 0, date 1980-01-01), entries in the given order, so a generated
// fixture has the same bytes on every machine.

export interface ZipEntry {
  readonly name: string;
  readonly data: string | Buffer;
}

export function buildZip(entries: readonly ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, 'utf8');
    const body = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const flags = 0x0800; // UTF-8 names

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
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

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

export const escapeXml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const contentTypes = (overrides: string) =>
  `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
  `<Default Extension="xml" ContentType="application/xml"/>${overrides}</Types>`;

const rels = (items: ReadonlyArray<readonly [id: string, type: string, target: string]>) =>
  `${XML_DECL}<Relationships xmlns="${PKG_REL}">` +
  items
    .map(
      ([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`,
    )
    .join('') +
  '</Relationships>';

/** A paragraph, or a table as rows of cell texts. */
export type DocxItem = string | ReadonlyArray<ReadonlyArray<string>>;

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** `word/document.xml` for the items; a paragraph's text is split into runs at `|` to mimic Word's run splitting. */
export function docxDocumentXml(items: readonly DocxItem[]): string {
  const paragraph = (text: string) =>
    '<w:p>' +
    text
      .split('|')
      .map((run) => `<w:r><w:t xml:space="preserve">${escapeXml(run)}</w:t></w:r>`)
      .join('') +
    '</w:p>';
  const body = items
    .map((item) =>
      typeof item === 'string'
        ? paragraph(item)
        : '<w:tbl>' +
          item
            .map(
              (row) =>
                '<w:tr>' +
                row.map((cell) => `<w:tc>${paragraph(cell)}</w:tc>`).join('') +
                '</w:tr>',
            )
            .join('') +
          '</w:tbl>',
    )
    .join('');
  return `${XML_DECL}<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`;
}

export function docxFile(items: readonly DocxItem[], documentXml = docxDocumentXml(items)): Buffer {
  return buildZip([
    {
      name: '[Content_Types].xml',
      data: contentTypes(
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
      ),
    },
    { name: '_rels/.rels', data: rels([['rId1', 'officeDocument', 'word/document.xml']]) },
    { name: 'word/document.xml', data: documentXml },
    { name: 'word/_rels/document.xml.rels', data: rels([]) },
  ]);
}

/** A cell: text (shared string), number, a formula with its cached value, or empty. */
export type XlsxCell =
  string | number | { readonly formula: string; readonly cached: number } | null;

const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

export function columnName(index: number): string {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

/** An XLSX with one sheet per entry of `sheets` (rows of cells). Strings go to the shared string table. */
export function xlsxFile(sheets: ReadonlyArray<ReadonlyArray<ReadonlyArray<XlsxCell>>>): Buffer {
  const shared: string[] = [];
  const index = new Map<string, number>();
  const sheetXml = (rows: ReadonlyArray<ReadonlyArray<XlsxCell>>) =>
    `${XML_DECL}<worksheet xmlns="${S}"><sheetData>` +
    rows
      .map((row, r) => {
        const cells = row
          .map((cell, c) => {
            const ref = `${columnName(c)}${String(r + 1)}`;
            if (cell === null) return '';
            if (typeof cell === 'number') return `<c r="${ref}"><v>${String(cell)}</v></c>`;
            if (typeof cell === 'object') {
              return `<c r="${ref}"><f>${escapeXml(cell.formula)}</f><v>${String(cell.cached)}</v></c>`;
            }
            let i = index.get(cell);
            if (i === undefined) {
              i = shared.length;
              shared.push(cell);
              index.set(cell, i);
            }
            return `<c r="${ref}" t="s"><v>${String(i)}</v></c>`;
          })
          .join('');
        return `<row r="${String(r + 1)}">${cells}</row>`;
      })
      .join('') +
    '</sheetData></worksheet>';
  const sheetParts = sheets.map((rows, i) => ({
    name: `xl/worksheets/sheet${String(i + 1)}.xml`,
    data: sheetXml(rows),
  }));
  const sst =
    `${XML_DECL}<sst xmlns="${S}" count="${String(shared.length)}" uniqueCount="${String(shared.length)}">` +
    shared.map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`).join('') +
    '</sst>';
  return buildZip([
    {
      name: '[Content_Types].xml',
      data: contentTypes(
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
          sheetParts
            .map(
              (p) =>
                `<Override PartName="/${p.name}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
            )
            .join(''),
      ),
    },
    { name: '_rels/.rels', data: rels([['rId1', 'officeDocument', 'xl/workbook.xml']]) },
    {
      name: 'xl/workbook.xml',
      data:
        `${XML_DECL}<workbook xmlns="${S}" xmlns:r="${REL}"><sheets>` +
        sheetParts
          .map(
            (_, i) =>
              `<sheet name="Blatt${String(i + 1)}" sheetId="${String(i + 1)}" r:id="rId${String(i + 1)}"/>`,
          )
          .join('') +
        '</sheets></workbook>',
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: rels([
        ...sheetParts.map(
          (_, i) =>
            [`rId${String(i + 1)}`, 'worksheet', `worksheets/sheet${String(i + 1)}.xml`] as const,
        ),
        [`rId${String(sheetParts.length + 1)}`, 'sharedStrings', 'sharedStrings.xml'],
      ]),
    },
    ...sheetParts,
    { name: 'xl/sharedStrings.xml', data: sst },
  ]);
}
