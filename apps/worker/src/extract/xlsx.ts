import {
  type ExtractionErrorCode,
  TEXT_MODEL_LIMITS,
  type TextCell,
  type TextModel,
} from '@durchschlag/core';
import { parseXml, readOoxmlParts } from '@durchschlag/ooxml';

import { clean, type ReadResult } from './docx.js';

// XLSX → text model (ADR-0014). Every sheet is one table (rows of cells with their addresses, `page` = sheet number
// in workbook order). Values only, read directly from the sheet XML and the shared string table:
//  - a formula is NEVER evaluated: its cached value (`<v>`) is used, and a formula without one is an empty cell;
//  - a number cell keeps its canonical text and is marked `numeric` (no locale applies to it);
//  - a number formatted as a date (built-in date formats 14-22, or a custom format with d/m/y and no text) becomes
//    `YYYY-MM-DD`, from the 1900 date system (the 1904 system is honoured when the workbook says so);
//  - booleans and error cells are skipped.

const DATE_BUILTIN = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

/** A custom number format that formats a date: has d, m or y outside quotes and brackets, and is not text-only. */
export function isDateFormat(code: string): boolean {
  const bare = code
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '');
  return /[dmy]/i.test(bare) && !/[#0?@]/.test(bare);
}

/** Excel serial day → ISO date. Serial 60 is the fictitious 1900-02-29; anything below 1 is not a date. */
export function serialToIsoDate(serial: number, date1904 = false): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2_958_465) return null;
  const days = Math.floor(serial) + (date1904 ? 1462 : 0);
  const base = Date.UTC(1899, 11, 30); // with the 1900 leap year bug, serial 61 = 1900-03-01
  const adjusted = !date1904 && days < 61 ? days + 1 : days;
  const date = new Date(base + adjusted * 86_400_000);
  return date.toISOString().slice(0, 10);
}

interface Styles {
  /** cellXfs index → is a date format. */
  readonly dateXf: readonly boolean[];
}

function readStyles(xml: string | undefined): Styles {
  if (!xml) return { dateXf: [] };
  const custom = new Map<number, string>();
  const dateXf: boolean[] = [];
  let inCellXfs = false;
  parseXml(xml, {
    open(name, a) {
      if (name === 'numFmt') custom.set(Number(a['numFmtId']), a['formatCode'] ?? '');
      else if (name === 'cellXfs') inCellXfs = true;
      else if (name === 'xf' && inCellXfs) {
        const id = Number(a['numFmtId'] ?? 0);
        const code = custom.get(id);
        dateXf.push(DATE_BUILTIN.has(id) || (code !== undefined && isDateFormat(code)));
      }
    },
    close(name) {
      if (name === 'cellXfs') inCellXfs = false;
    },
  });
  return { dateXf };
}

function readSharedStrings(xml: string | undefined): string[] | null {
  if (!xml) return [];
  const strings: string[] = [];
  let current: string[] | null = null;
  let inText = false;
  let phonetic = 0;
  const failure = parseXml(xml, {
    open(name) {
      if (name === 'si') current = [];
      else if (name === 'rPh') phonetic++;
      else if (name === 't' && phonetic === 0) inText = true;
    },
    text(text) {
      if (inText && current) current.push(text);
    },
    close(name) {
      if (name === 't') inText = false;
      else if (name === 'rPh') phonetic--;
      else if (name === 'si' && current) {
        strings.push(current.join(''));
        current = null;
      }
    },
  });
  return failure ? null : strings;
}

/** Sheet part names in workbook order, resolved through the workbook relationships, and the date system. */
function workbookInfo(
  workbook: string | undefined,
  rels: string | undefined,
): { sheets: string[] | null; date1904: boolean } {
  if (!workbook || !rels) return { sheets: null, date1904: false };
  const ids: string[] = [];
  let date1904 = false;
  parseXml(workbook, {
    open(name, a) {
      if (name === 'sheet') ids.push(a['r:id'] ?? '');
      if (name === 'workbookPr' && (a['date1904'] === '1' || a['date1904'] === 'true'))
        date1904 = true;
    },
  });
  const targets = new Map<string, string>();
  parseXml(rels, {
    open(name, a) {
      if (name === 'Relationship') targets.set(a['Id'] ?? '', a['Target'] ?? '');
    },
  });
  const sheets = ids.map((id) => {
    const target = (targets.get(id) ?? '').replace(/^\/?xl\//i, '').replace(/^\//, '');
    return `xl/${target}`.toLowerCase();
  });
  return { sheets, date1904 };
}

export function xlsxToModel(parts: ReadonlyMap<string, string>): ReadResult {
  const shared = readSharedStrings(parts.get('xl/sharedstrings.xml'));
  if (!shared) return { ok: false, code: 'text_model_malformed' };
  const styles = readStyles(parts.get('xl/styles.xml'));
  const info = workbookInfo(parts.get('xl/workbook.xml'), parts.get('xl/_rels/workbook.xml.rels'));
  const order =
    info.sheets ?? [...parts.keys()].filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n)).sort();
  const date1904 = info.date1904;

  const items: TextModel['items'][number][] = [];
  let cells = 0;
  let chars = 0;
  // Set inside the parser callbacks, which TypeScript cannot follow: declared wide on purpose.
  let overflow = null as ExtractionErrorCode | null;

  for (const [index, name] of order.entries()) {
    const xml = parts.get(name);
    if (xml === undefined) continue;
    const page = index + 1;
    const rows: TextCell[][] = [];
    let row: TextCell[] | null = null;
    let cell: {
      address: string;
      type: string;
      style: number;
      value: string[];
      inline: string[];
    } | null = null;
    let target: 'v' | 'inline' | null = null;

    const failure = parseXml(xml, {
      open(tag, a) {
        if (overflow) return;
        if (tag === 'row') row = [];
        else if (tag === 'c') {
          cell = {
            address: a['r'] ?? '',
            type: a['t'] ?? 'n',
            style: Number(a['s'] ?? 0),
            value: [],
            inline: [],
          };
        } else if (tag === 'v' && cell) target = 'v';
        else if (tag === 't' && cell?.type === 'inlineStr') target = 'inline';
        // `<f>` (the formula) is ignored on purpose: never evaluated, never read.
      },
      text(text) {
        if (overflow || !cell || !target) return;
        (target === 'v' ? cell.value : cell.inline).push(text);
      },
      close(tag) {
        if (overflow) return;
        if (tag === 'v' || tag === 't') target = null;
        else if (tag === 'c' && cell && row) {
          const text = cellText(cell, shared, styles, date1904);
          cell = null;
          if (text === null) return;
          row.push(text);
          chars += text.text.length;
          if (++cells > TEXT_MODEL_LIMITS.maxCells) overflow = 'too_many_cells';
          else if (chars > TEXT_MODEL_LIMITS.maxChars) overflow = 'text_too_long';
        } else if (tag === 'row' && row) {
          if (row.length > 0) rows.push(row.map((c) => ({ ...c, page })));
          row = null;
        }
      },
    });
    if (failure)
      return { ok: false, code: failure === 'ooxml_doctype' ? failure : 'text_model_malformed' };
    if (overflow) return { ok: false, code: overflow };
    if (rows.length > 0) items.push({ kind: 'table', page, rows });
    if (items.length > TEXT_MODEL_LIMITS.maxTables) return { ok: false, code: 'too_many_tables' };
  }
  return { ok: true, model: { format: 'xlsx', pages: order.length, items } };
}

const ADDRESS = /^[A-Z]{1,3}[1-9][0-9]{0,6}$/;

function cellText(
  cell: { address: string; type: string; style: number; value: string[]; inline: string[] },
  shared: readonly string[],
  styles: Styles,
  date1904: boolean,
): TextCell | null {
  const address = ADDRESS.test(cell.address) ? { address: cell.address } : {};
  const raw = cell.value.join('').trim();
  let text: string;
  switch (cell.type) {
    case 's':
      text = shared[Number(raw)] ?? '';
      break;
    case 'inlineStr':
      text = cell.inline.join('');
      break;
    case 'str': // formula with a string result: the cached value
      text = raw;
      break;
    case 'n': {
      if (raw === '' || !/^-?\d+(\.\d+)?(E[+-]?\d+)?$/i.test(raw)) return null;
      const number = Number(raw);
      if (styles.dateXf[cell.style]) {
        const iso = serialToIsoDate(number, date1904);
        return iso ? { text: iso, ...address } : null;
      }
      // Canonical text without exponent; at most 10 decimals (Excel stores 15 significant digits).
      const canonical = /e/i.test(raw) ? String(Number(number.toFixed(10))) : raw;
      return { text: canonical, numeric: true, ...address };
    }
    default: // b (boolean), e (error), d (ISO date strings are rare and not produced by Excel)
      return null;
  }
  const cleaned = clean(text);
  return cleaned ? { text: cleaned, ...address } : null;
}

export async function readXlsx(bytes: Uint8Array): Promise<ReadResult> {
  const read = await readOoxmlParts(
    bytes,
    (name) =>
      name === 'xl/workbook.xml' ||
      name === 'xl/_rels/workbook.xml.rels' ||
      name === 'xl/sharedstrings.xml' ||
      name === 'xl/styles.xml' ||
      /^xl\/worksheets\/[^/]+\.xml$/.test(name),
  );
  if (!read.ok) return read;
  if (read.type !== 'xlsx') return { ok: false, code: 'type_not_allowed' };
  return xlsxToModel(read.parts);
}
