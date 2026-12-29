import { describe, expect, it } from 'vitest';

import { euroFromMicros } from '../../app/operator/operator-view';
import { isOperator } from './operator';

const user = (email: string) => ({ kind: 'user' as const, email });

describe('the operator', () => {
  const env = { OPERATOR_EMAILS: ' Chef@example.test, ops@example.test,' };

  it('is a signed-in person with a listed address, whatever the case', () => {
    expect(isOperator(user('chef@example.test'), env)).toBe(true);
    expect(isOperator(user('OPS@example.test'), env)).toBe(true);
  });

  it('is nobody else: no part of an address, no demo, nobody without a session', () => {
    for (const email of ['', 'example.test', 'xchef@example.test', 'chef@example.test.evil.test'])
      expect(isOperator(user(email), env), email).toBe(false);
    expect(isOperator({ kind: 'demo', email: 'chef@example.test' }, env)).toBe(false);
    expect(isOperator(null, env)).toBe(false);
  });

  it('is nobody when the list is unset or empty', () => {
    for (const OPERATOR_EMAILS of [undefined, '', ' ', ',,'])
      for (const email of ['', 'chef@example.test'])
        expect(isOperator(user(email), { OPERATOR_EMAILS })).toBe(false);
  });
});

describe('the AI cost', () => {
  it('shows fractions of a cent without floating point', () => {
    expect(euroFromMicros(0, 'de')).toBe('0,0000 €');
    expect(euroFromMicros(1_234, 'de')).toBe('0,0012 €');
    expect(euroFromMicros(2_000_000, 'de')).toBe('2,0000 €');
    expect(euroFromMicros(12_345_678, 'en')).toBe('€12.3456');
  });
});
