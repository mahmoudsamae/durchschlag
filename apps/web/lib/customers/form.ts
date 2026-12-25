import {
  checkLeitwegId,
  type Customer,
  CustomerSchema,
  isValidVatId,
  normalizeLeitwegId,
  normalizeVatId,
  SkontoPercentSchema,
  type SkontoLevel,
} from '@durchschlag/core';
import type { CustomerRecord } from '@durchschlag/db';

// The customer form of /customers (ADR-0020): FormData in, the Customer of packages/core out, or one error code per
// field. A Leitweg-ID is checked strictly (format, state key, check digits) and sets XRechnung; "own reference" is
// taken as it is, because an ordinary number can have the same shape.

export const CUSTOMER_FIELDS = [
  'name',
  'street',
  'postalCode',
  'city',
  'country',
  'vatId',
  'email',
  'referenceKind',
  'buyerReference',
  'defaultFormat',
  'paymentDays',
  'paymentTerms',
  'skontoDays1',
  'skontoPercent1',
  'skontoDays2',
  'skontoPercent2',
] as const;
export type CustomerField = (typeof CUSTOMER_FIELDS)[number];

export type CustomerValues = Readonly<Record<CustomerField, string>>;
export type CustomerErrorCode =
  | 'required'
  | 'tooLong'
  | 'invalidVatId'
  | 'invalidEmail'
  | 'invalidCountry'
  | 'leitwegFormat'
  | 'leitwegState'
  | 'leitwegCheck'
  | 'invalidDays'
  | 'invalidPercent'
  | 'skontoOrder'
  | 'skontoAfterDue'
  | 'noHash'
  | 'invalid';
export type CustomerErrors = Partial<Record<CustomerField, CustomerErrorCode>>;

export type CustomerParse =
  | { readonly ok: true; readonly customer: Customer; readonly values: CustomerValues }
  | { readonly ok: false; readonly errors: CustomerErrors; readonly values: CustomerValues };

export const EMPTY_CUSTOMER: CustomerValues = {
  ...(Object.fromEntries(CUSTOMER_FIELDS.map((f) => [f, ''])) as CustomerValues),
  country: 'DE',
  referenceKind: 'own',
  defaultFormat: 'zugferd',
};

const clean = (value: unknown): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';

const germanDecimal = (percent: string): string => percent.replace('.', ',');

/** The form values of a stored customer. */
export function customerValues(c: CustomerRecord): CustomerValues {
  const [first, second] = c.skonto;
  return {
    name: c.name,
    street: c.address.street,
    postalCode: c.address.postalCode,
    city: c.address.city,
    country: c.address.country || 'DE',
    vatId: c.vatId ?? '',
    email: c.email ?? '',
    referenceKind: c.referenceKind ?? 'own',
    buyerReference: c.buyerReference ?? '',
    defaultFormat: c.defaultFormat,
    paymentDays: c.paymentDays === null ? '' : String(c.paymentDays),
    paymentTerms: c.paymentTerms ?? '',
    skontoDays1: first ? String(first.days) : '',
    skontoPercent1: first ? germanDecimal(first.percent) : '',
    skontoDays2: second ? String(second.days) : '',
    skontoPercent2: second ? germanDecimal(second.percent) : '',
  };
}

const MAX: Partial<Record<CustomerField, number>> = {
  name: 300,
  email: 254,
  paymentTerms: 500,
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const whole = (text: string, min: number, max: number): number | undefined =>
  /^\d{1,3}$/.test(text) && Number(text) >= min && Number(text) <= max ? Number(text) : undefined;

export function parseCustomerForm(source: FormData): CustomerParse {
  const raw = Object.fromEntries(CUSTOMER_FIELDS.map((f) => [f, clean(source.get(f))])) as Record<
    CustomerField,
    string
  >;
  const leitweg = raw.referenceKind === 'leitweg' && raw.buyerReference !== '';
  const v: CustomerValues = {
    ...raw,
    referenceKind: raw.referenceKind === 'leitweg' ? 'leitweg' : 'own',
    defaultFormat: leitweg || raw.defaultFormat === 'xrechnung' ? 'xrechnung' : 'zugferd',
  };
  const errors: CustomerErrors = {};

  for (const f of ['name', 'street', 'postalCode', 'city', 'country'] as const) {
    if (v[f] === '') errors[f] = 'required';
  }
  for (const f of CUSTOMER_FIELDS) {
    if (v[f].length > (MAX[f] ?? 200)) errors[f] = 'tooLong';
  }
  if (errors.country === undefined && !/^[A-Za-z]{2}$/.test(v.country)) {
    errors.country = 'invalidCountry';
  }
  const vatId = v.vatId === '' ? undefined : normalizeVatId(v.vatId);
  if (vatId !== undefined && !isValidVatId(vatId)) errors.vatId = 'invalidVatId';
  if (v.email !== '' && !EMAIL.test(v.email)) errors.email = 'invalidEmail';
  if (leitweg) {
    const problem = checkLeitwegId(v.buyerReference);
    if (problem !== undefined) {
      errors.buyerReference = (
        { format: 'leitwegFormat', state: 'leitwegState', check: 'leitwegCheck' } as const
      )[problem];
    }
    if (v.email === '') errors.email = 'required';
  }
  if (v.paymentTerms.includes('#')) errors.paymentTerms = 'noHash';
  const paymentDays = v.paymentDays === '' ? undefined : whole(v.paymentDays, 0, 365);
  if (v.paymentDays !== '' && paymentDays === undefined) errors.paymentDays = 'invalidDays';

  const skonto: SkontoLevel[] = [];
  for (const n of ['1', '2'] as const) {
    const daysField = `skontoDays${n}` as const;
    const percentField = `skontoPercent${n}` as const;
    if (v[daysField] === '' && v[percentField] === '') continue;
    const days = whole(v[daysField], 1, 365);
    const percent = v[percentField].replace(',', '.');
    if (days === undefined) errors[daysField] = v[daysField] === '' ? 'required' : 'invalidDays';
    if (!SkontoPercentSchema.safeParse(percent).success) {
      errors[percentField] = v[percentField] === '' ? 'required' : 'invalidPercent';
    }
    if (errors[daysField] !== undefined || errors[percentField] !== undefined) continue;
    if (days === undefined) continue;
    if (paymentDays !== undefined && days > paymentDays) errors[daysField] = 'skontoAfterDue';
    const first = skonto[0];
    if (n === '2') {
      if (!first) errors.skontoDays1 = 'required';
      else if (days <= first.days) errors.skontoDays2 = 'skontoOrder';
      else if (Number(percent) >= Number(first.percent)) errors.skontoPercent2 = 'skontoOrder';
    }
    skonto.push({ days, percent });
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors, values: v };

  // Optional keys are left out, not set to undefined: the schema is strict.
  const parsed = CustomerSchema.safeParse({
    name: v.name,
    address: {
      street: v.street,
      postalCode: v.postalCode,
      city: v.city,
      country: v.country.toUpperCase(),
    },
    ...(vatId !== undefined ? { vatId } : {}),
    ...(v.email !== '' ? { email: v.email } : {}),
    ...(v.buyerReference !== ''
      ? {
          referenceKind: v.referenceKind,
          buyerReference: leitweg ? normalizeLeitwegId(v.buyerReference) : v.buyerReference,
        }
      : {}),
    defaultFormat: v.defaultFormat,
    ...(paymentDays !== undefined ? { paymentDays } : {}),
    ...(v.paymentTerms !== '' ? { paymentTerms: v.paymentTerms } : {}),
    skonto,
  });
  if (!parsed.success) {
    // The checks above cover the contract; whatever slips through is shown on the field the schema names.
    const fallback: CustomerErrors = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.at(-1);
      const field = CUSTOMER_FIELDS.find((f) => f === key) ?? 'name';
      fallback[field] = 'invalid';
    }
    return { ok: false, errors: fallback, values: v };
  }
  return { ok: true, customer: parsed.data, values: v };
}
