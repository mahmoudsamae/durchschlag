import { describe, expect, it } from 'vitest';

import { price } from '../../app/incoming/money';

const NBSP = '\u00a0';

describe('unit price', () => {
  it.each([
    ['14.2', '14,20'],
    ['12.5', '12,50'],
    ['14', '14,00'],
    ['14.2000', '14,20'],
    ['0.125', '0,125'],
    ['0.0525', '0,0525'],
    ['1234.5', '1.234,50'],
    ['-0.5', '-0,50'],
    // More than four decimals in the document: shown in full, never rounded.
    ['0.012345', '0,012345'],
  ])('writes %s as %s €', (value, expected) => {
    expect(price(value, 'EUR')).toBe(`${expected}${NBSP}€`);
  });

  it('keeps another currency, and what is not a number', () => {
    expect(price('14.2', 'CHF')).toBe(`14,20${NBSP}CHF`);
    expect(price('1,5', 'EUR')).toBe('1,5');
    expect(price(null, 'EUR')).toBe('—');
  });
});
