// Checks for the seller's tax identifiers (BT-31 VAT identifier, BT-32 tax registration identifier). Format and, for
// Germany, the check digit. Whether the number exists and belongs to the seller is not checked here (VIES and the
// tax office know that); the check catches typing mistakes before they end up on a legal document.

/** Formats of EU VAT identifiers (EU Commission VIES, "Information on VAT number formats"). Greece uses EL. */
const VAT_FORMATS: Readonly<Record<string, RegExp>> = {
  AT: /^ATU\d{8}$/,
  BE: /^BE[01]\d{9}$/,
  BG: /^BG\d{9,10}$/,
  CY: /^CY\d{8}[A-Z]$/,
  CZ: /^CZ\d{8,10}$/,
  DE: /^DE\d{9}$/,
  DK: /^DK\d{8}$/,
  EE: /^EE\d{9}$/,
  EL: /^EL\d{9}$/,
  ES: /^ES[A-Z0-9]\d{7}[A-Z0-9]$/,
  FI: /^FI\d{8}$/,
  FR: /^FR[A-Z0-9]{2}\d{9}$/,
  HR: /^HR\d{11}$/,
  HU: /^HU\d{8}$/,
  IE: /^IE(\d{7}[A-W][A-I]?|\d[A-Z+*]\d{5}[A-W])$/,
  IT: /^IT\d{11}$/,
  LT: /^LT(\d{9}|\d{12})$/,
  LU: /^LU\d{8}$/,
  LV: /^LV\d{11}$/,
  MT: /^MT\d{8}$/,
  NL: /^NL\d{9}B\d{2}$/,
  PL: /^PL\d{10}$/,
  PT: /^PT\d{9}$/,
  RO: /^RO\d{2,10}$/,
  SE: /^SE\d{12}$/,
  SI: /^SI\d{8}$/,
  SK: /^SK\d{10}$/,
  XI: /^XI(\d{9}|\d{12}|GD\d{3}|HA\d{3})$/,
};

/** Canonical form: no spaces, upper case. */
export const normalizeVatId = (value: string): string => value.replace(/\s+/g, '').toUpperCase();

/**
 * German VAT identifier check digit: ISO 7064 MOD 11,10 over the first 8 digits (algorithm of the Bundeszentralamt
 * für Steuern, "Aufbau der Umsatzsteuer-Identifikationsnummern").
 */
function germanCheckDigitOk(digits: string): boolean {
  let product = 10;
  for (const char of digits.slice(0, 8)) {
    let sum = (Number(char) + product) % 10;
    if (sum === 0) sum = 10;
    product = (2 * sum) % 11;
  }
  let check = 11 - product;
  if (check === 10) check = 0;
  return check === Number(digits[8]);
}

/** True for a well-formed EU VAT identifier; for Germany the check digit must be right as well. */
export function isValidVatId(value: string): boolean {
  const id = normalizeVatId(value);
  const format = VAT_FORMATS[id.slice(0, 2)];
  if (!format?.test(id)) return false;
  return id.startsWith('DE') ? germanCheckDigitOk(id.slice(2)) : true;
}

/**
 * A German tax number (Steuernummer): 10 or 11 digits in the regional layout, 13 in the unified federal layout,
 * with optional slashes and spaces. Only the shape is checked; the check digit rules differ per Bundesland.
 */
export function isValidTaxNumber(value: string): boolean {
  if (!/^[\d/ ]+$/.test(value)) return false;
  const digits = value.replace(/[/ ]/g, '');
  return [10, 11, 13].includes(digits.length);
}
