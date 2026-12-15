// Finds where an extracted value is printed on the original, from the PDF.js text content of each page.
// Pure: no PDF.js import, so it runs in unit tests. Boxes are in PDF user space (origin bottom left, y up); the
// viewer converts them to screen pixels with its viewport.

/** The parts of a PDF.js `TextItem` we use. */
export interface TextItem {
  readonly str: string;
  /** [a, b, c, d, e, f]: e and f are the baseline start of the item. */
  readonly transform: readonly number[];
  readonly width: number;
  readonly height: number;
  readonly hasEOL?: boolean;
}

export interface Box {
  readonly page: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** How the value is printed: decides the candidate spellings. */
export type ValueKind = 'text' | 'date' | 'amount' | 'price' | 'quantity' | 'rate';

interface IndexedPage {
  readonly text: string;
  /** For every character of `text`: the item it came from, or -1 for an inserted separator. */
  readonly owner: readonly number[];
  /** For every character of `text`: its offset inside that item. */
  readonly offset: readonly number[];
  readonly items: readonly TextItem[];
}

const SPACE = /[\s\u00a0\u202f]+/g;

const normalize = (s: string): string => s.replace(SPACE, ' ').toLowerCase();

/** Joins the items of one page into a searchable string and remembers where every character came from. */
export function indexPage(items: readonly TextItem[]): IndexedPage {
  let text = '';
  const owner: number[] = [];
  const offset: number[] = [];
  items.forEach((item, i) => {
    const str = normalize(item.str);
    for (let k = 0; k < str.length; k += 1) {
      text += str.charAt(k);
      owner.push(i);
      offset.push(k);
    }
    // A separator between items keeps "Menge" "20" from reading as "menge20"; a doubled space is collapsed below.
    text += item.hasEOL === true ? '\n' : ' ';
    owner.push(-1);
    offset.push(-1);
  });
  return { text, owner, offset, items };
}

const groupThousands = (int: string): string => int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');

/** "1234.5" -> "1.234,50" (minDecimals 2) or "1.234,5" (minDecimals 0). */
function decimalDe(machine: string, minDecimals: number): string {
  const negative = machine.startsWith('-');
  const [int = '0', frac = ''] = (negative ? machine.slice(1) : machine).split('.');
  const trimmed = frac.replace(/0+$/, '');
  const decimals = trimmed.padEnd(minDecimals, '0');
  return `${negative ? '-' : ''}${groupThousands(int)}${decimals === '' ? '' : `,${decimals}`}`;
}

/** The spellings under which `value` may be printed on a German invoice, most specific first. */
export function candidates(value: string, kind: ValueKind): string[] {
  const v = value.trim();
  if (v === '') return [];
  switch (kind) {
    case 'text':
      return [v];
    case 'date': {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
      if (!m) return [v];
      const [, y = '', mo = '', d = ''] = m;
      return [`${d}.${mo}.${y}`, v];
    }
    case 'amount':
    case 'price':
      return [...new Set([decimalDe(v, 2), decimalDe(v, 0)])];
    case 'quantity':
      return [decimalDe(v, 0)];
    case 'rate':
      return [`${decimalDe(v, 0)} %`, `${decimalDe(v, 0)}%`];
  }
}

const isWordChar = (ch: string | undefined): boolean =>
  ch !== undefined && /[\p{L}\p{N}]/u.test(ch);

/** A match must not be part of a longer number or word: "20" must not hit "120" or "20,50". */
function standsAlone(text: string, start: number, end: number): boolean {
  const before = text[start - 1];
  const after = text[end];
  const afterNext = text[end + 1];
  if (isWordChar(before) || isWordChar(after)) return false;
  // "20" inside "20,50" or "1.20": a separator directly followed by a digit continues the number.
  if ((after === ',' || after === '.') && afterNext !== undefined && /\d/.test(afterNext))
    return false;
  const beforePrev = text[start - 2];
  if ((before === ',' || before === '.') && beforePrev !== undefined && /\d/.test(beforePrev)) {
    return false;
  }
  return true;
}

function boxOf(page: IndexedPage, pageNumber: number, start: number, end: number): Box | undefined {
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (let c = start; c < end; c += 1) {
    const i = page.owner[c];
    if (i === undefined || i < 0) continue;
    const item = page.items[i];
    if (item === undefined) continue;
    const len = Math.max(normalize(item.str).length, 1);
    const charWidth = item.width / len;
    const k = page.offset[c] ?? 0;
    const left = (item.transform[4] ?? 0) + charWidth * k;
    const baseline = item.transform[5] ?? 0;
    x0 = Math.min(x0, left);
    x1 = Math.max(x1, left + charWidth);
    // Descenders sit a little below the baseline; 20 % of the font height covers them.
    y0 = Math.min(y0, baseline - item.height * 0.2);
    y1 = Math.max(y1, baseline + item.height);
  }
  if (!Number.isFinite(x0)) return undefined;
  return { page: pageNumber, x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export interface LocateOptions {
  /** Prefer the match closest to this box (same row first), e.g. the line name for a line's quantity. */
  readonly near?: Box | undefined;
}

/**
 * The box of the first standalone occurrence of `value` on any page, or undefined.
 * With `near`, matches on the same page and row as `near` win, then the closest one.
 */
export function locateValue(
  pages: readonly (readonly TextItem[])[],
  value: string,
  kind: ValueKind,
  options: LocateOptions = {},
): Box | undefined {
  const indexed = pages.map(indexPage);
  for (const candidate of candidates(value, kind)) {
    const needle = normalize(candidate);
    if (needle.length === 0) continue;
    const found: Box[] = [];
    indexed.forEach((page, p) => {
      for (let at = page.text.indexOf(needle); at >= 0; at = page.text.indexOf(needle, at + 1)) {
        if (!standsAlone(page.text, at, at + needle.length)) continue;
        const box = boxOf(page, p + 1, at, at + needle.length);
        if (box) found.push(box);
      }
    });
    if (found.length === 0) continue;
    const near = options.near;
    if (near === undefined) return found[0];
    const score = (b: Box): number => {
      if (b.page !== near.page) return 1e9 + Math.abs(b.page - near.page);
      const sameRow = Math.abs(b.y - near.y) < Math.max(near.height, b.height) / 2;
      const dy = Math.abs(b.y - near.y);
      const dx = Math.abs(b.x - near.x);
      return (sameRow ? 0 : 1e6) + dy * 1000 + dx;
    };
    return found.reduce((best, b) => (score(b) < score(best) ? b : best));
  }
  return undefined;
}
