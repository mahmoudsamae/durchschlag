// Dates as people type them: "14.12.2026" (German) or "14/12/2026" (English, day first), to ISO "2026-12-14" and
// back. Integer arithmetic only: no Date object, so no time zone can shift a day (a date is not a moment).

export type DateLocale = 'de' | 'en';
export type DateProblem = 'format' | 'invalid';
export type DateParse =
  | { readonly ok: true; readonly iso: string }
  | { readonly ok: false; readonly problem: 'empty' | DateProblem };

const SEPARATOR: Readonly<Record<DateLocale, string>> = { de: '.', en: '/' };
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

const isLeapYear = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** Days of month `m` (1-12) in year `y`. */
export function daysInMonth(y: number, m: number): number {
  if (m === 2) return isLeapYear(y) ? 29 : 28;
  return [4, 6, 9, 11].includes(m) ? 30 : 31;
}

const pad = (n: number): string => String(n).padStart(2, '0');

function check(y: number, m: number, d: number): DateParse {
  if (y < 1000 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) {
    return { ok: false, problem: 'invalid' };
  }
  return { ok: true, iso: `${String(y)}-${pad(m)}-${pad(d)}` };
}

/** Typed text -> ISO date. Accepts the locale's day-first form (one or two digits for day and month) and ISO. */
export function parseDateText(text: string, locale: DateLocale = 'de'): DateParse {
  const t = text.trim();
  if (t === '') return { ok: false, problem: 'empty' };
  const iso = ISO.exec(t);
  if (iso) return check(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const sep = SEPARATOR[locale].replace('.', '\\.');
  const local = new RegExp(`^(\\d{1,2})${sep}(\\d{1,2})${sep}(\\d{4})$`).exec(t);
  if (!local) return { ok: false, problem: 'format' };
  return check(Number(local[3]), Number(local[2]), Number(local[1]));
}

/** ISO date -> "14.12.2026" / "14/12/2026". Anything that is not a valid ISO date comes back unchanged. */
export function formatDateText(iso: string, locale: DateLocale = 'de'): string {
  const m = ISO.exec(iso);
  if (!m || !check(Number(m[1]), Number(m[2]), Number(m[3])).ok) return iso;
  const sep = SEPARATOR[locale];
  return `${m[3] ?? ''}${sep}${m[2] ?? ''}${sep}${m[1] ?? ''}`;
}
