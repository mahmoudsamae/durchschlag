import { describe, expect, it } from 'vitest';

import {
  parseAmount,
  parseDate,
  parseNumber,
  parseQuantityText,
  parseVatRateText,
  splitQuantityUnit,
  unitCode,
} from './parse.js';

describe('numbers', () => {
  it.each([
    ['1.234,56', 'de', '1234.56', false],
    ['1,234.56', 'de', '1234.56', false],
    ['1.234,56 €', 'en', '1234.56', false],
    ['EUR 90,00', 'de', '90.00', false],
    ['4,50', 'en', '4.50', false],
    ['1.234', 'de', '1234', true],
    ['1,234', 'en', '1234', true],
    ['1,234', 'de', '1.234', true],
    ['1.234.567', 'de', '1234567', false],
    ['-12,00', 'de', '-12.00', false],
    ['12,00-', 'de', '-12.00', false],
    ['(12.00)', 'en', '-12.00', false],
    ['0,00', 'de', '0.00', false],
  ] as const)('%s (%s) → %s', (raw, locale, value, ambiguous) => {
    expect(parseNumber(raw, locale)).toEqual({ value, ambiguous });
  });

  it('refuses what is not a number', () => {
    expect(parseNumber('abc', 'de')).toBeNull();
    expect(parseNumber('1.2.3,4,5', 'de')).toBeNull();
    expect(parseNumber('', 'de')).toBeNull();
  });

  it('takes an XLSX number cell as it is, without locale rules', () => {
    expect(parseNumber('1234.5', 'de', true)).toEqual({ value: '1234.5', ambiguous: false });
    expect(parseNumber('1.234,5', 'de', true)).toBeNull();
  });

  it('amounts have at most two decimals, quantities four', () => {
    expect(parseAmount('12,345', 'de')).toBeNull();
    expect(parseAmount('12,50', 'de')?.value).toBe('12.50');
    expect(parseQuantityText('1,2345', 'de')?.value).toBe('1.2345');
  });

  it('VAT rates: percent sign and decimals; unusual rates are ambiguous', () => {
    expect(parseVatRateText('19 %', 'de')).toEqual({ value: '19', ambiguous: false });
    expect(parseVatRateText('7,00%', 'de')).toEqual({ value: '7', ambiguous: false });
    expect(parseVatRateText('16 %', 'de')).toEqual({ value: '16', ambiguous: true });
    expect(parseVatRateText('190 %', 'de')).toBeNull();
  });
});

describe('dates', () => {
  it.each([
    ['14.12.2026', '2026-12-14', false],
    ['Regensburg, den 14.12.2026', '2026-12-14', false],
    ['2026-12-14', '2026-12-14', false],
    ['14. Dezember 2026', '2026-12-14', false],
    ['14 December 2026', '2026-12-14', false],
    ['December 14, 2026', '2026-12-14', false],
    ['14.12.26', '2026-12-14', true],
    ['14/12/2026', '2026-12-14', false],
    ['12/14/2026', '2026-12-14', false],
    ['03/04/2026', '2026-04-03', true],
  ] as const)('%s → %s', (raw, value, ambiguous) => {
    expect(parseDate(raw)).toEqual({ value, ambiguous });
  });

  it('refuses impossible and implausible dates', () => {
    expect(parseDate('31.02.2026')).toBeNull();
    expect(parseDate('14.12.1899')).toBeNull();
    expect(parseDate('14 Tage netto')).toBeNull();
  });
});

describe('units', () => {
  it('maps printed units to the codes the review form offers, and does not guess others', () => {
    expect(unitCode('Stk.')).toBe('H87');
    expect(unitCode('Std')).toBe('HUR');
    expect(unitCode('m²')).toBe('MTK');
    expect(unitCode('pauschal')).toBe('C62');
    expect(unitCode('Paletten')).toBeNull();
    expect(splitQuantityUnit('2 Stk')).toEqual({ number: '2', unit: 'Stk' });
    expect(splitQuantityUnit('1,5')).toEqual({ number: '1,5', unit: null });
  });
});
