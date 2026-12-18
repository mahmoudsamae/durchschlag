import { describe, expect, it } from 'vitest';

import { isValidTaxNumber, isValidVatId, normalizeVatId } from './index.js';

describe('isValidVatId', () => {
  it.each([
    'DE123456788',
    'DE987654328',
    'de 123 456 788',
    'ATU12345678',
    'FR12345678901',
    'NL123456789B01',
  ])('accepts %s', (id) => {
    expect(isValidVatId(id)).toBe(true);
  });

  it.each([
    ['DE123456789', 'wrong German check digit'],
    ['DE12345678', 'too short'],
    ['DE1234567890', 'too long'],
    ['DE12345678A', 'letter'],
    ['XX123456788', 'unknown country'],
    ['ATU1234567', 'too short for AT'],
    ['123456788', 'no country prefix'],
    ['', 'empty'],
  ])('rejects %s (%s)', (id) => {
    expect(isValidVatId(id)).toBe(false);
  });

  it('normalizes spaces and case', () => {
    expect(normalizeVatId(' de 123 456 788 ')).toBe('DE123456788');
  });
});

describe('isValidTaxNumber', () => {
  it.each(['123/456/78901', '12/345/67890', '2893081508152', '12 345 67890'])('accepts %s', (n) => {
    expect(isValidTaxNumber(n)).toBe(true);
  });
  it.each(['', '12345', '123/456/789012345', 'abc/def/ghijk', '12-345-67890'])(
    'rejects %s',
    (n) => {
      expect(isValidTaxNumber(n)).toBe(false);
    },
  );
});
