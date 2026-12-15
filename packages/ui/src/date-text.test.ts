import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { daysInMonth, formatDateText, parseDateText } from './date-text.js';

const iso = (text: string, locale: 'de' | 'en' = 'de') => {
  const r = parseDateText(text, locale);
  return r.ok ? r.iso : r.problem;
};

describe('parseDateText', () => {
  it('reads German dates, with or without leading zeros', () => {
    expect(iso('14.12.2026')).toBe('2026-12-14');
    expect(iso('1.2.2026')).toBe('2026-02-01');
    expect(iso('  01.02.2026 ')).toBe('2026-02-01');
  });

  it('reads English dates day first', () => {
    expect(iso('14/12/2026', 'en')).toBe('2026-12-14');
    expect(iso('14.12.2026', 'en')).toBe('format');
    expect(iso('14/12/2026', 'de')).toBe('format');
  });

  it('accepts ISO as typed or pasted', () => {
    expect(iso('2026-12-14')).toBe('2026-12-14');
    expect(iso('2026-02-30')).toBe('invalid');
  });

  it('knows 29 February', () => {
    expect(iso('29.02.2024')).toBe('2024-02-29');
    expect(iso('29.02.2000')).toBe('2000-02-29');
    expect(iso('29.02.2025')).toBe('invalid');
    expect(iso('29.02.1900')).toBe('invalid');
    expect(iso('29.02.2100')).toBe('invalid');
  });

  it('rejects days and months that do not exist', () => {
    expect(iso('31.04.2026')).toBe('invalid');
    expect(iso('31.12.2026')).toBe('2026-12-31');
    expect(iso('32.01.2026')).toBe('invalid');
    expect(iso('00.01.2026')).toBe('invalid');
    expect(iso('14.13.2026')).toBe('invalid');
    expect(iso('14.00.2026')).toBe('invalid');
  });

  it('rejects what is not a date at all', () => {
    expect(iso('')).toBe('empty');
    expect(iso('   ')).toBe('empty');
    expect(iso('14.12.26')).toBe('format');
    expect(iso('heute')).toBe('format');
    expect(iso('14.12.2026x')).toBe('format');
    expect(iso('14-12-2026')).toBe('format');
  });

  it('keeps the day across the daylight-saving switches (no time zone involved)', () => {
    expect(iso('29.03.2026')).toBe('2026-03-29');
    expect(iso('25.10.2026')).toBe('2026-10-25');
    expect(iso('01.01.2027')).toBe('2027-01-01');
  });

  it('never creates a Date object', () => {
    const source = readFileSync(join(import.meta.dirname, 'date-text.ts'), 'utf8');
    expect(source).not.toMatch(/\bDate\s*[.(]|new Date/);
  });
});

describe('formatDateText', () => {
  it('writes the locale form and leaves anything else alone', () => {
    expect(formatDateText('2026-12-14')).toBe('14.12.2026');
    expect(formatDateText('2026-12-14', 'en')).toBe('14/12/2026');
    expect(formatDateText('2026-02-30')).toBe('2026-02-30');
    expect(formatDateText('30.02.2026')).toBe('30.02.2026');
  });

  it('round-trips every day of a leap year', () => {
    for (let m = 1; m <= 12; m += 1) {
      for (let d = 1; d <= daysInMonth(2024, m); d += 1) {
        const date = `2024-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        expect(iso(formatDateText(date))).toBe(date);
        expect(iso(formatDateText(date, 'en'), 'en')).toBe(date);
      }
    }
  });
});
