import { DEMO_MASTER_DATA } from '@durchschlag/db';
import { describe, expect, it } from 'vitest';

import { paymentChanged, parseCompanyForm, valuesOf, type CompanyValues } from './company-form';

const GOOD: Record<string, string> = {
  name: 'Bäckerei Muster GmbH',
  street: 'Musterstraße 1',
  postalCode: '93047',
  city: 'Regensburg',
  country: 'DE',
  vatId: 'DE123456788',
  taxRegistrationId: '',
  legalRegistrationId: 'HRB 12345 Amtsgericht Regensburg',
  contactName: 'Anna Muster',
  contactPhone: '+49 941 5550100',
  contactEmail: 'rechnung@baeckerei-muster.example',
  iban: 'DE89 3704 0044 0532 0130 00',
  bic: 'cobadeffxxx',
  paymentTerms: 'Zahlbar innerhalb von 14 Tagen ohne Abzug.',
};
const form = (changes: Record<string, string> = {}) => {
  const data = new FormData();
  for (const [k, v] of Object.entries({ ...GOOD, ...changes })) data.set(k, v);
  return data;
};
const errorsOf = (changes: Record<string, string>) => {
  const r = parseCompanyForm(form(changes));
  return r.ok ? {} : r.errors;
};

describe('parseCompanyForm', () => {
  it('builds the master data of packages/core: canonical IBAN, upper-case BIC, seller email from the contact', () => {
    const r = parseCompanyForm(form());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.master.payment).toEqual({
      meansCode: '58',
      iban: 'DE89370400440532013000',
      bic: 'COBADEFFXXX',
      paymentTerms: 'Zahlbar innerhalb von 14 Tagen ohne Abzug.',
    });
    expect(r.master.seller.vatId).toBe('DE123456788');
    expect(r.master.seller.email).toBe('rechnung@baeckerei-muster.example');
    expect(r.master.contact).toEqual({
      name: 'Anna Muster',
      phone: '+49 941 5550100',
      email: 'rechnung@baeckerei-muster.example',
    });
  });

  it('accepts a tax number instead of a VAT identifier, and either one alone', () => {
    expect(errorsOf({ vatId: '', taxRegistrationId: '123/456/78901' })).toEqual({});
    expect(errorsOf({ taxRegistrationId: '123/456/78901' })).toEqual({});
  });

  it('needs one of them, and says so on both fields', () => {
    expect(errorsOf({ vatId: '', taxRegistrationId: '' })).toEqual({
      vatId: 'vatOrTax',
      taxRegistrationId: 'vatOrTax',
    });
  });

  it.each([
    ['iban', 'DE89370400440532013001', 'invalidIban'],
    ['iban', 'DE8937040044053201300', 'invalidIban'],
    ['iban', 'hallo', 'invalidIban'],
    ['vatId', 'DE123456789', 'invalidVatId'],
    ['vatId', 'XX123', 'invalidVatId'],
    ['taxRegistrationId', '12', 'invalidTaxNumber'],
    ['bic', 'ABC', 'invalidBic'],
    ['contactEmail', 'kein-mail', 'invalidEmail'],
    ['contactPhone', '12', 'invalidPhone'],
    ['contactPhone', 'abcdefgh', 'invalidPhone'],
    ['country', 'Deutschland', 'invalidCountry'],
    ['name', 'x'.repeat(201), 'tooLong'],
  ])('rejects %s = %s with %s', (field, value, code) => {
    expect(errorsOf({ [field]: value })[field as keyof CompanyValues]).toBe(code);
  });

  it.each([
    'name',
    'street',
    'postalCode',
    'city',
    'contactName',
    'contactPhone',
    'contactEmail',
    'iban',
  ])('requires %s', (field) => {
    expect(errorsOf({ [field]: '   ' })[field as keyof CompanyValues]).toBe('required');
  });

  it('keeps the typed values when it fails, so the form can show them again', () => {
    const r = parseCompanyForm(form({ iban: 'DE00' }));
    expect(r.ok).toBe(false);
    expect(r.values.name).toBe('Bäckerei Muster GmbH');
    expect(r.values.iban).toBe('DE00');
  });

  it('ignores keys that are not fields (nothing the form did not offer reaches the master data)', () => {
    const data = form();
    data.set('seller', '{"name":"evil"}');
    data.set('payment.iban', 'DE02120300000000202051');
    const r = parseCompanyForm(data);
    expect(r.ok && r.master.payment.iban).toBe('DE89370400440532013000');
  });

  it('round-trips through the form values', () => {
    const values = valuesOf(DEMO_MASTER_DATA);
    const r = parseCompanyForm({ ...values });
    expect(r.ok && r.master).toEqual(DEMO_MASTER_DATA);
  });

  it('shows empty values with Germany for a new company', () => {
    expect(valuesOf(null).country).toBe('DE');
    expect(valuesOf(null).iban).toBe('');
  });
});

describe('paymentChanged', () => {
  const stored = DEMO_MASTER_DATA;
  const withPayment = (p: Partial<typeof stored.payment>) => ({
    ...stored,
    payment: { ...stored.payment, ...p },
  });
  it('is true for the first IBAN, a new IBAN and a new or removed BIC', () => {
    expect(paymentChanged(null, stored)).toBe(true);
    expect(paymentChanged(stored, withPayment({ iban: 'DE02120300000000202051' }))).toBe(true);
    expect(paymentChanged(stored, withPayment({ bic: 'BYLADEM1001' }))).toBe(true);
    const noBic = { meansCode: stored.payment.meansCode, iban: stored.payment.iban };
    expect(paymentChanged(stored, { ...stored, payment: noBic })).toBe(true);
  });
  it('is false for everything else', () => {
    expect(
      paymentChanged(stored, { ...stored, seller: { ...stored.seller, name: 'Anders GmbH' } }),
    ).toBe(false);
    expect(paymentChanged(stored, withPayment({ paymentTerms: 'Sofort.' }))).toBe(false);
  });
});
