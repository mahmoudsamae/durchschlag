import { describe, expect, it } from 'vitest';

import { checkLeitwegId, leitwegCheckDigits } from './leitweg.js';

// The specification 2.0.2 has one worked example (chapter 2.4): 04011000-1234512345-06. It has no invalid example, so
// the invalid cases below are derived from that one by breaking one rule at a time.
describe('Leitweg-ID check (specification 2.0.2)', () => {
  it('accepts the worked example of the specification, in any case and with outer spaces', () => {
    expect(leitwegCheckDigits('04011000', '1234512345')).toBe('06');
    expect(checkLeitwegId('04011000-1234512345-06')).toBeUndefined();
    expect(checkLeitwegId(' 04011000-1234512345-06 ')).toBeUndefined();
  });

  it('counts letters as 10 to 35, not case sensitive', () => {
    const digits = leitwegCheckDigits('991', 'abc12');
    expect(digits).toBe(leitwegCheckDigits('991', 'ABC12'));
    expect(checkLeitwegId(`991-abc12-${digits}`)).toBeUndefined();
  });

  it.each(['99', '991', '99123', '99123456', '991234567', '991234567890'])(
    'takes a coarse address of length of %s, with and without a fine address',
    (coarse) => {
      expect(checkLeitwegId(`${coarse}-${leitwegCheckDigits(coarse)}`)).toBeUndefined();
      expect(checkLeitwegId(`${coarse}-X1-${leitwegCheckDigits(coarse, 'X1')}`)).toBeUndefined();
    },
  );

  it.each([
    ['04011000-1234512345-07', 'check'],
    ['04011000-1234512346-06', 'check'],
    ['04011000-1234512345', 'format'],
    ['0401-1234512345-06', 'format'],
    ['04011000-1234512345-6', 'format'],
    ['04011000_1234512345-06', 'format'],
    ['04011000-12 45-06', 'format'],
    [`04011000-${'A'.repeat(31)}-06`, 'format'],
    ['K-1042', 'format'],
    ['', 'format'],
  ] as const)('refuses %s (%s)', (value, problem) => {
    expect(checkLeitwegId(value)).toBe(problem);
  });

  it.each(['17', '00', '98'])('refuses the state key %s', (state) => {
    expect(checkLeitwegId(`${state}-${leitwegCheckDigits(state)}`)).toBe('state');
  });
});
