import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';

import de from '../messages/de.json';
import en from '../messages/en.json';

// Counts follow the plural rules of the language: "1 Rechnung", "2 Rechnungen", "0 Rechnungen".

const tDe = createTranslator({ locale: 'de', messages: de });
const tEn = createTranslator({ locale: 'en', messages: en });

describe('counts in messages', () => {
  it.each([
    [0, '0 Rechnungen', '0 invoices'],
    [1, '1 Rechnung', '1 invoice'],
    [2, '2 Rechnungen', '2 invoices'],
  ])('%i exported invoices', (count, german, english) => {
    expect(tDe('invoices.exportCount', { count })).toBe(german);
    expect(tEn('invoices.exportCount', { count })).toBe(english);
  });

  it('minutes on the dashboard and the plan limit', () => {
    expect(tDe('dashboard.avgValue', { minutes: 1 })).toBe('1 Minute im Mittel');
    expect(tDe('dashboard.avgValue', { minutes: 4 })).toBe('4 Minuten im Mittel');
    expect(tEn('dashboard.avgValue', { minutes: 1 })).toBe('1 minute on average');
    for (const key of ['invoice.finalize.limitUpgrade', 'invoice.finalize.limitTop'] as const) {
      expect(tDe(key, { limit: 1 })).toContain('1 festgeschriebene Rechnung im Monat, und die ist');
      expect(tDe(key, { limit: 5 })).toContain(
        '5 festgeschriebene Rechnungen im Monat, und die sind',
      );
      expect(tEn(key, { limit: 1 })).toContain('1 finalized invoice a month, and it is');
      expect(tEn(key, { limit: 5 })).toContain('5 finalized invoices a month, and they are');
    }
  });

  // A bare quantity in front of a word is the bug this guards against. "{used} von {limit}" has no noun to inflect.
  it.each([
    ['de', de],
    ['en', en],
  ])('%s: no bare quantity stands in front of a noun', (_locale, messages) => {
    const bare: string[] = [];
    const walk = (node: unknown, path: string): void => {
      if (typeof node === 'string') {
        if (/\{(count|limit|minutes|days|hours|used|n)\} (?!(?:von|of) )\p{L}/u.test(node))
          bare.push(path);
      } else if (node && typeof node === 'object') {
        for (const [key, value] of Object.entries(node)) walk(value, `${path}.${key}`);
      }
    };
    walk(messages, _locale);
    expect(bare).toEqual([]);
  });
});
