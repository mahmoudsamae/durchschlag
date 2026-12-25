import { describe, expect, it } from 'vitest';

import { customerMatchKey, CustomerSchema, matchCustomer } from './customers.js';

const base = {
  name: 'Café Beispiel GmbH',
  address: { street: 'Beispielweg 2', postalCode: '93049', city: 'Regensburg', country: 'DE' },
  defaultFormat: 'zugferd',
  skonto: [],
};
const parse = (change: Record<string, unknown>) => CustomerSchema.safeParse({ ...base, ...change });
const paths = (change: Record<string, unknown>) =>
  parse(change).error?.issues.map((i) => i.path.join('.')) ?? [];

describe('the customer contract', () => {
  it('stores the VAT identifier in canonical form and checks it per country prefix', () => {
    expect(parse({ vatId: ' de 987654328 ' }).data?.vatId).toBe('DE987654328');
    expect(parse({ vatId: 'ATU12345678' }).success).toBe(true);
    for (const vatId of ['DE987654321', 'DE98765432', 'ATU1234567', 'XX123456789']) {
      expect(paths({ vatId })).toEqual(['vatId']);
    }
  });

  it('checks a Leitweg-ID strictly, and demands XRechnung and an email with it', () => {
    const leitweg = {
      referenceKind: 'leitweg',
      buyerReference: '04011000-1234512345-06',
      defaultFormat: 'xrechnung',
      email: 'rechnung@amt.example',
    };
    expect(parse(leitweg).success).toBe(true);
    expect(paths({ ...leitweg, buyerReference: '04011000-1234512345-07' })).toEqual([
      'buyerReference',
    ]);
    expect(paths({ ...leitweg, defaultFormat: 'zugferd' })).toEqual(['defaultFormat']);
    expect(paths({ ...leitweg, email: undefined })).toEqual(['email']);
  });

  it('takes an own reference of the same shape as it is', () => {
    expect(parse({ referenceKind: 'own', buyerReference: '4711-12' }).success).toBe(true);
    expect(paths({ buyerReference: '4711-12' })).toEqual(['buyerReference']);
    expect(paths({ referenceKind: 'own' })).toEqual(['buyerReference']);
  });

  it('refuses a "#" in payment terms: it would be read as Skonto markup in BT-20', () => {
    expect(paths({ paymentTerms: '#SKONTO#' })).toEqual(['paymentTerms']);
  });
});

describe('matching', () => {
  const c = (id: string, name: string, postalCode: string, vatId?: string) => ({
    id,
    matchKey: customerMatchKey(name),
    postalCode,
    vatId,
  });
  const list = [
    c('a', 'Müller & Söhne GmbH', '93047', 'DE987654328'),
    c('b', 'Müller GmbH', '93047'),
  ];
  const buyer = (name: string, postalCode: string, vatId = '') => ({ name, postalCode, vatId });

  it('folds case, umlauts, punctuation and spacing, but keeps the legal form', () => {
    expect(customerMatchKey('MUELLER &  Soehne GmbH.')).toBe(
      customerMatchKey('Müller & Söhne GmbH'),
    );
    expect(customerMatchKey('Müller AG')).not.toBe(customerMatchKey('Müller GmbH'));
  });

  it('matches by VAT identifier first, then by name and post code', () => {
    expect(matchCustomer(buyer('Ganz anders', '10115', 'de 987654328'), list)).toBe('a');
    expect(matchCustomer(buyer('mueller gmbh', ' 93047 '), list)).toBe('b');
  });

  it('suggests nothing without a post code, for another one, or when two fit', () => {
    expect(matchCustomer(buyer('Müller GmbH', ''), list)).toBeUndefined();
    expect(matchCustomer(buyer('Müller GmbH', '10115'), list)).toBeUndefined();
    expect(
      matchCustomer(buyer('Müller GmbH', '93047'), [...list, c('d', 'Müller GmbH', '93047')]),
    ).toBeUndefined();
  });
});
