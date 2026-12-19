import { buildZip, type ZipEntry } from './zip-write.js';

// Writers for test files and eval fixtures (`@durchschlag/ooxml/testing`). The ZIP writer itself lives in
// zip-write.ts so production exports reuse it (ADR-0018). Output stays deterministic.

export { buildZip, type ZipEntry };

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
