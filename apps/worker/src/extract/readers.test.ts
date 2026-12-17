import { join } from 'node:path';

import { TEXT_MODEL_LIMITS, TextModelSchema } from '@durchschlag/core';
import { buildZip, docxDocumentXml, docxFile, xlsxFile } from '@durchschlag/ooxml/testing';
import { describe, expect, it } from 'vitest';

import { pdfFile } from '../testing/pdf-writer.js';
import { runChild } from './child.js';
import { docxToModel, readDocx } from './docx.js';
import { layoutPage } from './pdf-layout.js';
import { readPdf } from './pdf.js';
import { isDateFormat, readXlsx, serialToIsoDate, xlsxToModel } from './xlsx.js';

// Text model readers (ADR-0014). Every input is generated here (fictitious content, no binaries in the repository).
// The PDF tests run the real child process from dist/ (`pnpm test` builds first).

const DIST = join(import.meta.dirname, '..', '..', 'dist', 'extract');
const pdfOptions = { script: join(DIST, 'pdf-child.js') };

describe('DOCX', () => {
  it('keeps paragraphs and tables in document order, joining Word run splits', async () => {
    const result = await readDocx(
      docxFile([
        'Rech|nung RE-1',
        [
          ['Menge', 'Betrag'],
          ['2', '9,00 €'],
        ],
        'Zahlbar bis: 14.01.2027',
      ]),
    );
    expect(result).toEqual({
      ok: true,
      model: {
        format: 'docx',
        items: [
          { kind: 'block', text: 'Rechnung RE-1' },
          {
            kind: 'table',
            rows: [
              [{ text: 'Menge' }, { text: 'Betrag' }],
              [{ text: '2' }, { text: '9,00 €' }],
            ],
          },
          { kind: 'block', text: 'Zahlbar bis: 14.01.2027' },
        ],
      },
    });
    if (result.ok) expect(TextModelSchema.safeParse(result.model).success).toBe(true);
  });

  it('flattens a table inside a cell into that cell', () => {
    const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const p = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
    const xml = `<w:document ${W}><w:body><w:tbl><w:tr><w:tc>${p('a')}<w:tbl><w:tr><w:tc>${p('b')}</w:tc></w:tr></w:tbl></w:tc></w:tr></w:tbl></w:body></w:document>`;
    expect(docxToModel(xml)).toEqual({
      ok: true,
      model: { format: 'docx', items: [{ kind: 'table', rows: [[{ text: 'a b' }]] }] },
    });
  });

  it('refuses a DOCTYPE in document.xml (XXE)', () => {
    const xml =
      '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><w:document>&e;</w:document>';
    expect(docxToModel(xml)).toEqual({ ok: false, code: 'ooxml_doctype' });
  });

  it('gives each limit its own code', () => {
    const many = (n: number, text = 'a') => Array.from({ length: n }, () => text);
    expect(docxToModel(docxDocumentXml(many(TEXT_MODEL_LIMITS.maxBlocks + 1)))).toMatchObject({
      code: 'too_many_blocks',
    });
    const table = [['x']];
    expect(
      docxToModel(docxDocumentXml(many(TEXT_MODEL_LIMITS.maxTables + 1).map(() => table))),
    ).toMatchObject({
      code: 'too_many_tables',
    });
    const wide = Array.from({ length: TEXT_MODEL_LIMITS.maxCells / 100 + 1 }, () => many(100));
    expect(docxToModel(docxDocumentXml([wide]))).toMatchObject({ code: 'too_many_cells' });
    const long = 'a'.repeat(1000);
    expect(
      docxToModel(docxDocumentXml(many(TEXT_MODEL_LIMITS.maxChars / 1000 + 1, long))),
    ).toMatchObject({
      code: 'text_too_long',
    });
  });

  it('runs the intake checks again: a macro part is refused', async () => {
    const zip = buildZip([
      { name: '[Content_Types].xml', data: '<Types/>' },
      { name: 'word/document.xml', data: '<w:document/>' },
      { name: 'word/vbaProject.bin', data: 'x' },
    ]);
    expect(await readDocx(zip)).toEqual({ ok: false, code: 'ooxml_macro' });
  });
});

describe('XLSX', () => {
  it('reads shared strings and numbers with their addresses, one table per sheet', async () => {
    const result = await readXlsx(
      xlsxFile([
        [
          ['Menge', 'Preis'],
          [2, 4.5],
        ],
        [['Blatt 2']],
      ]),
    );
    expect(result).toEqual({
      ok: true,
      model: {
        format: 'xlsx',
        pages: 2,
        items: [
          {
            kind: 'table',
            page: 1,
            rows: [
              [
                { text: 'Menge', address: 'A1', page: 1 },
                { text: 'Preis', address: 'B1', page: 1 },
              ],
              [
                { text: '2', numeric: true, address: 'A2', page: 1 },
                { text: '4.5', numeric: true, address: 'B2', page: 1 },
              ],
            ],
          },
          { kind: 'table', page: 2, rows: [[{ text: 'Blatt 2', address: 'A1', page: 2 }]] },
        ],
      },
    });
  });

  it('uses the cached value of a formula and never evaluates it', async () => {
    // The cached value says 90; the formula would say something else. We must report 90.
    const result = await readXlsx(
      xlsxFile([[[{ formula: 'B1*1000+HYPERLINK("http://x")', cached: 90 }]]]),
    );
    expect(result.ok && result.model.items).toEqual([
      { kind: 'table', page: 1, rows: [[{ text: '90', numeric: true, address: 'A1', page: 1 }]] },
    ]);
  });

  it('turns a date-formatted serial into an ISO date', () => {
    const sheet =
      '<worksheet><sheetData><row r="1"><c r="A1" s="1"><v>46370</v></c><c r="B1"><v>46370</v></c></row></sheetData></worksheet>';
    const styles =
      '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd.mm.yyyy"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>';
    const model = xlsxToModel(
      new Map([
        ['xl/worksheets/sheet1.xml', sheet],
        ['xl/styles.xml', styles],
      ]),
    );
    expect(model.ok && model.model.items).toEqual([
      {
        kind: 'table',
        page: 1,
        rows: [
          [
            { text: '2026-12-14', address: 'A1', page: 1 },
            { text: '46370', numeric: true, address: 'B1', page: 1 },
          ],
        ],
      },
    ]);
  });

  it('knows date formats and serials, including the 1900 leap year bug', () => {
    expect(isDateFormat('dd.mm.yyyy')).toBe(true);
    expect(isDateFormat('#,##0.00 "€"')).toBe(false);
    expect(isDateFormat('"Menge" 0')).toBe(false);
    expect(serialToIsoDate(1)).toBe('1900-01-01');
    expect(serialToIsoDate(61)).toBe('1900-03-01');
    expect(serialToIsoDate(46370)).toBe('2026-12-14');
    expect(serialToIsoDate(46370 - 1462, true)).toBe('2026-12-14');
    expect(serialToIsoDate(0)).toBeNull();
  });

  it('caps cells', () => {
    const rows = Array.from({ length: TEXT_MODEL_LIMITS.maxCells / 10 + 1 }, () =>
      Array.from({ length: 10 }, () => 1),
    );
    const sheet =
      '<worksheet><sheetData>' +
      rows.map((r) => `<row>${r.map(() => '<c><v>1</v></c>').join('')}</row>`).join('') +
      '</sheetData></worksheet>';
    expect(xlsxToModel(new Map([['xl/worksheets/sheet1.xml', sheet]]))).toEqual({
      ok: false,
      code: 'too_many_cells',
    });
  });
});

describe('PDF layout', () => {
  const item = (text: string, x: number, y: number) => ({
    text,
    x,
    y,
    width: text.length * 5,
    height: 10,
  });

  it('single-cell lines are blocks; consecutive multi-cell lines form a table', () => {
    const items = layoutPage(
      [
        item('Rechnung', 50, 50),
        item('Menge', 50, 100),
        item('Betrag', 300, 100),
        item('2', 50, 115),
        item('9,00', 300, 115.5),
        item('Danke', 50, 200),
      ],
      1,
    );
    expect(items.map((i) => i.kind)).toEqual(['block', 'table', 'block']);
    expect(items[1]).toMatchObject({
      rows: [
        [{ text: 'Menge' }, { text: 'Betrag' }],
        [{ text: '2' }, { text: '9,00' }],
      ],
    });
  });

  it('joins pieces of one word and words of one cell', () => {
    const [block] = layoutPage(
      [
        item('Rech', 50, 50),
        { text: 'nung', x: 70, y: 50, width: 20, height: 10 },
        item('RE-1', 93, 50),
      ],
      1,
    );
    expect(block).toMatchObject({ kind: 'block', text: 'Rechnung RE-1' });
  });
});

describe('PDF in a child process', () => {
  it('reads the text layer with positions, umlauts and the euro sign', async () => {
    const pdf = pdfFile([
      {
        texts: [
          { text: 'Rechnung für Café Beispiel', x: 50, y: 60 },
          { text: 'Menge', x: 50, y: 120 },
          { text: 'Betrag', x: 400, y: 120 },
          { text: '2', x: 50, y: 135 },
          { text: '9,00 €', x: 400, y: 135 },
        ],
      },
    ]);
    const result = await readPdf(pdf, pdfOptions);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.model.pages).toBe(1);
    expect(result.model.items[0]).toMatchObject({
      kind: 'block',
      text: 'Rechnung für Café Beispiel',
      page: 1,
      x: 50,
      y: 60,
    });
    expect(result.model.items[1]).toMatchObject({
      kind: 'table',
      rows: [
        [{ text: 'Menge' }, { text: 'Betrag' }],
        [{ text: '2' }, { text: '9,00 €' }],
      ],
    });
  });

  it('a PDF without a text layer gives no_text_layer (no OCR)', async () => {
    expect(await readPdf(pdfFile([{ image: true }]), pdfOptions)).toEqual({
      ok: false,
      code: 'no_text_layer',
    });
  });

  it('a broken PDF fails with a code, not a crash', async () => {
    expect(await readPdf(Buffer.from('%PDF-1.7\nnot really\n%%EOF'), pdfOptions)).toEqual({
      ok: false,
      code: 'pdf_text_failed',
    });
  });
});

describe('the child process sandbox', () => {
  const script = (name: string) => join(import.meta.dirname, '__fixtures__', name);

  it('sees no environment at all: WORKER_DATABASE_URL is not there', async () => {
    process.env['WORKER_DATABASE_URL'] ??= 'postgres://worker:secret@127.0.0.1/x';
    const outcome = await runChild({
      script: script('print-env.mjs'),
      input: new Uint8Array(),
      timeoutMs: 10_000,
      maxOldSpaceMb: 64,
      maxOutputBytes: 64 * 1024,
    });
    expect(outcome.kind).toBe('exit');
    if (outcome.kind !== 'exit') return;
    const keys = JSON.parse(outcome.stdout) as string[];
    expect(keys).not.toContain('WORKER_DATABASE_URL');
    expect(keys).not.toContain('DATABASE_URL');
    expect(outcome.stdout).not.toContain('secret');
  });

  it('a child that hangs is killed at the timeout: pdf_text_timeout', async () => {
    const started = performance.now();
    const result = await readPdf(new Uint8Array([1]), {
      script: script('hang.mjs'),
      timeoutMs: 500,
    });
    expect(result).toEqual({ ok: false, code: 'pdf_text_timeout' });
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it('an answer that does not match the schema is refused', async () => {
    const result = await readPdf(new Uint8Array(), { script: script('lie.mjs') });
    expect(result).toEqual({ ok: false, code: 'text_model_malformed' });
  });
});
