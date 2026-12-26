import { describe, expect, it } from 'vitest';

import { customerValues, EMPTY_CUSTOMER, parseCustomerForm } from './form';

const form = (change: Record<string, string> = {}) => {
  const data = new FormData();
  const values = {
    ...EMPTY_CUSTOMER,
    name: 'Stadt Beispielhausen',
    street: 'Rathausplatz 1',
    postalCode: '93047',
    city: 'Regensburg',
    ...change,
  };
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};
const parse = (change: Record<string, string> = {}) => parseCustomerForm(form(change));
const errors = (change: Record<string, string>) => {
  const result = parse(change);
  return result.ok ? {} : result.errors;
};
const ok = (change: Record<string, string> = {}) => {
  const result = parse(change);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.customer;
};

describe('the customer form', () => {
  it('reads a plain customer, with German decimals for Skonto', () => {
    expect(
      ok({ vatId: 'de 987654328', paymentDays: '30', skontoDays1: '14', skontoPercent1: '2,5' }),
    ).toMatchObject({
      vatId: 'DE987654328',
      defaultFormat: 'zugferd',
      paymentDays: 30,
      skonto: [{ days: 14, percent: '2.5' }],
    });
  });

  it('sets XRechnung for a Leitweg-ID and demands the email', () => {
    const leitweg = { referenceKind: 'leitweg', buyerReference: '04011000-1234512345-06' };
    expect(errors(leitweg)).toEqual({ email: 'required' });
    expect(ok({ ...leitweg, email: 'rechnung@stadt.example' })).toMatchObject({
      defaultFormat: 'xrechnung',
      referenceKind: 'leitweg',
    });
    expect(
      errors({
        ...leitweg,
        email: 'a@b.example',
        buyerReference: '04011000-1234512345-07',
      }),
    ).toEqual({ buyerReference: 'leitwegCheck' });
  });

  it('keeps an own reference of the same shape, and drops the kind without a reference', () => {
    expect(ok({ buyerReference: '4711-12' })).toMatchObject({
      referenceKind: 'own',
      defaultFormat: 'zugferd',
    });
    expect(ok({ referenceKind: 'leitweg' })).not.toHaveProperty('referenceKind');
  });

  it('names what is wrong', () => {
    expect(errors({ name: '', vatId: 'DE1', country: 'DEU', paymentTerms: '# 1' })).toEqual({
      name: 'required',
      vatId: 'invalidVatId',
      country: 'invalidCountry',
      paymentTerms: 'noHash',
    });
    expect(errors({ skontoDays1: '14' })).toEqual({ skontoPercent1: 'required' });
    expect(errors({ skontoDays2: '14', skontoPercent2: '1' })).toEqual({
      skontoDays1: 'required',
    });
    expect(errors({ paymentDays: '7', skontoDays1: '14', skontoPercent1: '2' })).toEqual({
      skontoDays1: 'skontoAfterDue',
    });
    expect(
      errors({ skontoDays1: '14', skontoPercent1: '2', skontoDays2: '7', skontoPercent2: '1' }),
    ).toEqual({ skontoDays2: 'skontoOrder' });
    expect(
      errors({ skontoDays1: '7', skontoPercent1: '2', skontoDays2: '14', skontoPercent2: '3' }),
    ).toEqual({ skontoPercent2: 'skontoOrder' });
  });

  it('round-trips a stored customer through the form', () => {
    const values = customerValues({
      id: 'x',
      name: 'Stadt Beispielhausen',
      address: { street: 'Rathausplatz 1', postalCode: '93047', city: 'Regensburg', country: 'DE' },
      vatId: null,
      email: 'rechnung@stadt.example',
      buyerReference: '04011000-1234512345-06',
      referenceKind: 'leitweg',
      defaultFormat: 'xrechnung',
      paymentDays: 30,
      paymentTerms: null,
      skonto: [
        { days: 7, percent: '3' },
        { days: 14, percent: '1.5' },
      ],
      archived: false,
    });
    expect(ok(values)).toMatchObject({
      skonto: [
        { days: 7, percent: '3' },
        { days: 14, percent: '1.5' },
      ],
      referenceKind: 'leitweg',
    });
  });
});
