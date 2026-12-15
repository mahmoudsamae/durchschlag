import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DEFAULT_LOCALE, LOCALES, parseLocale, parseTheme } from './preferences';

function keys(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null) return [prefix];
  return Object.entries(value).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k));
}

const load = (locale: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, '..', 'messages', `${locale}.json`), 'utf8'));

describe('preferences', () => {
  it('defaults to German and the system theme for unknown or missing cookies', () => {
    expect(DEFAULT_LOCALE).toBe('de');
    expect(parseLocale(undefined)).toBe('de');
    expect(parseLocale('fr')).toBe('de');
    expect(parseLocale('en')).toBe('en');
    expect(parseTheme('neon')).toBe('system');
    expect(parseTheme('dark')).toBe('dark');
  });
});

describe('message files', () => {
  const de = keys(load('de')).sort();

  it.each(LOCALES.filter((l) => l !== 'de'))('%s has exactly the same keys as de', (locale) => {
    expect(keys(load(locale)).sort()).toEqual(de);
  });

  it.each([...LOCALES])('%s has no empty strings and no exclamation marks', (locale) => {
    const walk = (value: unknown): string[] =>
      typeof value === 'string' ? [value] : Object.values(value as object).flatMap(walk);
    for (const text of walk(load(locale))) {
      expect(text.trim()).not.toBe('');
      expect(text).not.toContain('!');
    }
  });
});
