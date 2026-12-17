import {
  isValidIsoDate,
  parseCents,
  parsePrice,
  parseQuantity,
  parseVatRate,
} from '@durchschlag/core';

// Parsing of printed numbers, dates and units (ADR-0014). No arithmetic here: a number is rewritten as a canonical
// decimal STRING (`1234.56`), and core turns it into cents or scaled integers. A parse reports whether it had to
// guess (`ambiguous`), so the extractor can lower the confidence instead of presenting a guess as certain.

export type Locale = 'de' | 'en';

export interface Parsed {
  readonly value: string;
  readonly ambiguous: boolean;
}

const CURRENCY = /€|\beur\b|\beuro\b|\$|\busd\b|£|\bgbp\b|\bchf\b/gi;

/**
 * A printed number → canonical decimal string. German `1.234,56`, English `1,234.56`, plain `1234.56`. A lone
 * separator followed by exactly three digits (`1.234`, `1,234`) is decided by the document locale and marked
 * ambiguous. Negative as `-12,00`, `12,00-` or `(12,00)`.
 */
export function parseNumber(raw: string, locale: Locale, numeric = false): Parsed | null {
  if (numeric) return /^-?\d+(\.\d+)?$/.test(raw) ? { value: raw, ambiguous: false } : null;
  let text = raw.replace(CURRENCY, '').replace(/\s+/g, '').replace(/[−–]/g, '-');
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (text.startsWith('-')) {
    negative = !negative;
    text = text.slice(1);
  } else if (text.endsWith('-')) {
    negative = !negative;
    text = text.slice(0, -1);
  } else if (text.startsWith('+')) text = text.slice(1);

  let value: string | null = null;
  let ambiguous = false;
  if (/^\d+$/.test(text)) value = text;
  else if (/^\d{1,3}(\.\d{3})+,\d+$/.test(text)) value = text.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(,\d{3})+\.\d+$/.test(text)) value = text.replace(/,/g, '');
  else if (/^\d{1,3}(\.\d{3}){2,}$/.test(text)) value = text.replace(/\./g, '');
  else if (/^\d{1,3}(,\d{3}){2,}$/.test(text)) value = text.replace(/,/g, '');
  else if (/^\d+,\d+$/.test(text)) {
    const decimals = text.length - text.indexOf(',') - 1;
    if (decimals === 3 && locale === 'en' && /^\d{1,3},\d{3}$/.test(text)) {
      value = text.replace(',', '');
      ambiguous = true;
    } else {
      value = text.replace(',', '.');
      ambiguous = decimals === 3;
    }
  } else if (/^\d+\.\d+$/.test(text)) {
    const decimals = text.length - text.indexOf('.') - 1;
    if (decimals === 3 && locale === 'de' && /^\d{1,3}\.\d{3}$/.test(text)) {
      value = text.replace('.', '');
      ambiguous = true;
    } else {
      value = text;
      ambiguous = decimals === 3;
    }
  }
  if (value === null) return null;
  value = value.replace(/^0+(?=\d)/, '');
  return { value: negative && !/^0(\.0+)?$/.test(value) ? `-${value}` : value, ambiguous };
}

/** An amount with at most 2 decimals (core `parseCents`), or null. Trailing zeros beyond 2 decimals are dropped. */
export function parseAmount(raw: string, locale: Locale, numeric = false): Parsed | null {
  const n = parseNumber(raw, locale, numeric);
  if (!n) return null;
  const value = n.value.replace(/(\.\d{2})0+$/, '$1');
  return parseCents(value).ok ? { value, ambiguous: n.ambiguous } : null;
}

export function parseQuantityText(raw: string, locale: Locale, numeric = false): Parsed | null {
  const n = parseNumber(raw, locale, numeric);
  if (!n) return null;
  const value = n.value.replace(/(\.\d{4})0+$/, '$1');
  return parseQuantity(value).ok ? { value, ambiguous: n.ambiguous } : null;
}

export function parseUnitPriceText(raw: string, locale: Locale, numeric = false): Parsed | null {
  const n = parseNumber(raw, locale, numeric);
  if (!n || n.value.startsWith('-')) return null;
  const value = n.value.replace(/(\.\d{4})0+$/, '$1');
  return parsePrice(value).ok ? { value, ambiguous: n.ambiguous } : null;
}

/** "19 %", "19,00%", "7" → "19" / "7". Only rates German VAT law knows are certain; others are ambiguous. */
export function parseVatRateText(raw: string, locale: Locale, numeric = false): Parsed | null {
  const text = raw.replace(/%|ust|mwst|vat/gi, '').trim();
  if (text === '') return null;
  const n = parseNumber(text, locale, numeric);
  if (!n || n.value.startsWith('-')) return null;
  const value = n.value.includes('.') ? n.value.replace(/\.?0+$/, '') : n.value;
  if (!parseVatRate(value).ok || Number(value) > 30) return null;
  return { value, ambiguous: n.ambiguous || !['0', '7', '19'].includes(value) };
}

const MONTHS: Readonly<Record<string, number>> = {
  januar: 1,
  jänner: 1,
  january: 1,
  jan: 1,
  februar: 2,
  february: 2,
  feb: 2,
  märz: 3,
  maerz: 3,
  march: 3,
  mar: 3,
  mrz: 3,
  april: 4,
  apr: 4,
  mai: 5,
  may: 5,
  juni: 6,
  june: 6,
  jun: 6,
  juli: 7,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sept: 9,
  sep: 9,
  oktober: 10,
  october: 10,
  okt: 10,
  oct: 10,
  november: 11,
  nov: 11,
  dezember: 12,
  december: 12,
  dez: 12,
  dec: 12,
};

const iso = (y: number, m: number, d: number) =>
  `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/** Plausible for an invoice: a real calendar date between 2000 and 2099. */
const plausible = (y: number, m: number, d: number) =>
  y >= 2000 && y <= 2099 && isValidIsoDate(iso(y, m, d));

const year4 = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

/**
 * The first date in a text → ISO. `14.12.2026`, `14.12.26`, `2026-12-14`, `14. Dezember 2026`, `14 December 2026`,
 * `December 14, 2026`. Slashes (`03/04/2026`) are ambiguous unless one part is over 12: read as day/month (the
 * European order) and marked ambiguous. Two-digit years are marked ambiguous too.
 */
export function parseDate(raw: string): Parsed | null {
  const text = raw.toLowerCase().replace(/\s+/g, ' ');
  let m = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return plausible(y, mo, d) ? { value: iso(y, mo, d), ambiguous: false } : null;
  }
  m = /\b(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d{2})\b/.exec(text);
  if (m) {
    const [d, mo, y] = [Number(m[1]), Number(m[2]), year4(m[3] ?? '')];
    return plausible(y, mo, d)
      ? { value: iso(y, mo, d), ambiguous: (m[3] ?? '').length === 2 }
      : null;
  }
  m = /\b(\d{1,2})\.?\s([a-zäö]+)\.?,?\s(\d{4})\b/.exec(text);
  if (m && MONTHS[m[2] ?? ''] !== undefined) {
    const [d, mo, y] = [Number(m[1]), MONTHS[m[2] ?? ''] ?? 0, Number(m[3])];
    return plausible(y, mo, d) ? { value: iso(y, mo, d), ambiguous: false } : null;
  }
  m = /\b([a-z]+)\.?\s(\d{1,2})(st|nd|rd|th)?,?\s(\d{4})\b/.exec(text);
  if (m && MONTHS[m[1] ?? ''] !== undefined) {
    const [mo, d, y] = [MONTHS[m[1] ?? ''] ?? 0, Number(m[2]), Number(m[4])];
    return plausible(y, mo, d) ? { value: iso(y, mo, d), ambiguous: false } : null;
  }
  m = /\b(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/.exec(text);
  if (m) {
    const [a, b, y] = [Number(m[1]), Number(m[2]), year4(m[3] ?? '')];
    if (a > 12 && plausible(y, b, a)) return { value: iso(y, b, a), ambiguous: false };
    if (b > 12 && plausible(y, a, b)) return { value: iso(y, a, b), ambiguous: false };
    return plausible(y, b, a) ? { value: iso(y, b, a), ambiguous: true } : null;
  }
  return null;
}

/** Printed units → the UN/ECE codes the review form offers. Unknown units are not guessed. */
const UNITS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(stk|stück|stueck|st|pcs|pc|piece|pieces|x)$/, 'H87'],
  [/^(h|std|stunde|stunden|hour|hours|hr|hrs)$/, 'HUR'],
  [/^(tag|tage|day|days|d)$/, 'DAY'],
  [/^(m²|m2|qm|sqm|square metres?)$/, 'MTK'],
  [/^(m|lfm|meter|metre|metres|meters)$/, 'MTR'],
  [/^(kg|kilogramm|kilogram)$/, 'KGM'],
  [/^(l|liter|litre|litres|liters)$/, 'LTR'],
  [/^(pauschal|pausch|psch|pauschale|pa|flat|lump sum|einheit|unit|le)$/, 'C62'],
];

export function unitCode(raw: string): string | null {
  const text = raw.toLowerCase().replace(/\./g, '').trim();
  for (const [pattern, code] of UNITS) if (pattern.test(text)) return code;
  return null;
}

/** "2 Stk" or "1,5 h" in a quantity cell → number and unit. */
export function splitQuantityUnit(raw: string): { number: string; unit: string | null } {
  const m = /^\s*([-+(]?[\d.,]+[)]?-?)\s*([^\d\s].*)?$/.exec(raw);
  if (!m) return { number: raw, unit: null };
  return { number: m[1] ?? raw, unit: m[2]?.trim() ?? null };
}
