import {
  isValidIban,
  isValidTaxNumber,
  isValidVatId,
  normalizeIban,
  normalizeVatId,
  TenantMasterDataSchema,
  type TenantMasterData,
} from '@durchschlag/core';

// The master-data form of /settings/company: FormData in, the TenantMasterData of packages/core out, or one error
// code per field (the page maps a code to a plain sentence). Checks run in code, never in the browser only: IBAN
// check digits (ISO 13616 mod 97), VAT identifier format and German check digit, tax number shape.

export const COMPANY_FIELDS = [
  'name',
  'street',
  'postalCode',
  'city',
  'country',
  'vatId',
  'taxRegistrationId',
  'legalRegistrationId',
  'contactName',
  'contactPhone',
  'contactEmail',
  'iban',
  'bic',
  'paymentTerms',
] as const;
export type CompanyField = (typeof COMPANY_FIELDS)[number];

export type CompanyValues = Readonly<Record<CompanyField, string>>;
export type CompanyErrorCode =
  | 'required'
  | 'tooLong'
  | 'invalidVatId'
  | 'invalidTaxNumber'
  | 'vatOrTax'
  | 'invalidIban'
  | 'invalidBic'
  | 'invalidEmail'
  | 'invalidPhone'
  | 'invalidCountry'
  | 'invalid';
export type CompanyErrors = Partial<Record<CompanyField, CompanyErrorCode>>;

export type CompanyParse =
  | { readonly ok: true; readonly master: TenantMasterData; readonly values: CompanyValues }
  | { readonly ok: false; readonly errors: CompanyErrors; readonly values: CompanyValues };

const MAX = 200;
const clean = (value: FormDataEntryValue | null | undefined): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';

/** The raw text of every field, trimmed. Missing keys become ''. */
export function readCompanyValues(source: FormData | Record<string, unknown>): CompanyValues {
  const get = (key: string): string =>
    source instanceof FormData ? clean(source.get(key)) : clean(source[key] as string | undefined);
  return Object.fromEntries(COMPANY_FIELDS.map((f) => [f, get(f)])) as CompanyValues;
}

/** The form values of stored master data, to pre-fill the form. */
export function valuesOf(master: TenantMasterData | null): CompanyValues {
  const empty = Object.fromEntries(COMPANY_FIELDS.map((f) => [f, ''])) as Record<
    CompanyField,
    string
  >;
  if (!master) return { ...empty, country: 'DE' };
  const { seller, payment, contact } = master;
  return {
    name: seller.name,
    street: seller.address.street,
    postalCode: seller.address.postalCode,
    city: seller.address.city,
    country: seller.address.country,
    vatId: seller.vatId ?? '',
    taxRegistrationId: seller.taxRegistrationId ?? '',
    legalRegistrationId: seller.legalRegistrationId ?? '',
    contactName: contact?.name ?? '',
    contactPhone: contact?.phone ?? '',
    contactEmail: contact?.email ?? seller.email ?? '',
    iban: payment.iban,
    bic: payment.bic ?? '',
    paymentTerms: payment.paymentTerms ?? '',
  };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const BIC = /^[A-Za-z]{4}[A-Za-z]{2}[A-Za-z0-9]{2}([A-Za-z0-9]{3})?$/;

export function parseCompanyForm(source: FormData | Record<string, unknown>): CompanyParse {
  const v = readCompanyValues(source);
  const errors: CompanyErrors = {};

  for (const f of [
    'name',
    'street',
    'postalCode',
    'city',
    'contactName',
    'contactPhone',
    'contactEmail',
    'iban',
  ] as const) {
    if (v[f] === '') errors[f] = 'required';
  }
  for (const f of COMPANY_FIELDS) {
    if (errors[f] === undefined && v[f].length > MAX) errors[f] = 'tooLong';
  }
  if (errors.country === undefined && !/^[A-Za-z]{2}$/.test(v.country))
    errors.country = 'invalidCountry';

  const vatId = v.vatId === '' ? undefined : normalizeVatId(v.vatId);
  if (vatId !== undefined && !isValidVatId(vatId)) errors.vatId = 'invalidVatId';
  if (v.taxRegistrationId !== '' && !isValidTaxNumber(v.taxRegistrationId)) {
    errors.taxRegistrationId = 'invalidTaxNumber';
  }
  // § 14 Abs. 4 Nr. 2 UStG: the tax number or the VAT identifier, one of them.
  if (v.vatId === '' && v.taxRegistrationId === '') {
    errors.vatId = 'vatOrTax';
    errors.taxRegistrationId = 'vatOrTax';
  }
  if (errors.iban === undefined && !isValidIban(v.iban)) errors.iban = 'invalidIban';
  if (v.bic !== '' && !BIC.test(v.bic)) errors.bic = 'invalidBic';
  if (errors.contactEmail === undefined && !EMAIL.test(v.contactEmail))
    errors.contactEmail = 'invalidEmail';
  if (
    errors.contactPhone === undefined &&
    (!/^[+()\d\s/.-]{5,40}$/.test(v.contactPhone) || (v.contactPhone.match(/\d/g) ?? []).length < 5)
  ) {
    errors.contactPhone = 'invalidPhone';
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors, values: v };

  // Optional keys are left out, not set to undefined: the schema is strict.
  const candidate = {
    seller: {
      name: v.name,
      address: {
        street: v.street,
        postalCode: v.postalCode,
        city: v.city,
        country: v.country.toUpperCase(),
      },
      ...(vatId !== undefined ? { vatId } : {}),
      ...(v.taxRegistrationId !== '' ? { taxRegistrationId: v.taxRegistrationId } : {}),
      ...(v.legalRegistrationId !== '' ? { legalRegistrationId: v.legalRegistrationId } : {}),
      email: v.contactEmail,
    },
    payment: {
      meansCode: '58' as const,
      iban: normalizeIban(v.iban),
      ...(v.bic !== '' ? { bic: v.bic.toUpperCase() } : {}),
      ...(v.paymentTerms !== '' ? { paymentTerms: v.paymentTerms } : {}),
    },
    contact: { name: v.contactName, phone: v.contactPhone, email: v.contactEmail },
  };
  const parsed = TenantMasterDataSchema.safeParse(candidate);
  if (!parsed.success) {
    // The checks above cover the contract; whatever slips through is shown on the field the schema names.
    const fallback: CompanyErrors = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.at(-1);
      const field = (COMPANY_FIELDS as readonly (string | number | symbol | undefined)[]).includes(
        key,
      )
        ? (key as CompanyField)
        : 'name';
      fallback[field] = 'invalid';
    }
    return { ok: false, errors: fallback, values: v };
  }
  return { ok: true, master: parsed.data, values: v };
}

/** True when the payment details (IBAN or BIC) differ: the change that needs a recent sign-in. */
export function paymentChanged(stored: TenantMasterData | null, next: TenantMasterData): boolean {
  return (
    stored?.payment.iban !== next.payment.iban ||
    (stored.payment.bic ?? '') !== (next.payment.bic ?? '')
  );
}
