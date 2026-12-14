import { divRoundHalfAwayFromZero, type VatRate } from './decimal.js';
import { type Cents, cents } from './money.js';

// VAT category codes of EN 16931 (UNTDID 5305 subset). Category L and M (Canary Islands, Ceuta/Melilla) are not
// supported. Rule sources: official XRechnung validator configuration, see ADR-0007.

export const VAT_CATEGORY_CODES = ['S', 'Z', 'E', 'AE', 'K', 'G', 'O'] as const;
export type VatCategoryCode = (typeof VAT_CATEGORY_CODES)[number];

/** What the VAT rate (BT-152, BT-96, BT-103, BT-119) must look like in a category. */
export type RateRule = 'positive' | 'zero' | 'absent';

export interface VatCategoryInfo {
  readonly code: VatCategoryCode;
  /** Prefix of the category's business rules. Intra-community supply (code K) uses BR-IC. */
  readonly rulePrefix: 'BR-S' | 'BR-Z' | 'BR-E' | 'BR-AE' | 'BR-IC' | 'BR-G' | 'BR-O';
  readonly name: { readonly de: string; readonly en: string };
  /** BR-X-05, BR-X-06, BR-X-07 */
  readonly rate: RateRule;
  /** BR-S-10, BR-Z-10 (forbidden); BR-E-10, BR-AE-10, BR-IC-10, BR-G-10, BR-O-10 (required) */
  readonly exemptionReason: 'required' | 'forbidden';
  /** BR-S-01 (one or more); BR-Z-01, BR-E-01, BR-AE-01, BR-IC-01, BR-G-01, BR-O-01 (exactly one) */
  readonly breakdown: 'one-or-more' | 'exactly-one';
  /** BR-X-02, BR-X-03, BR-X-04: what the seller must (or must not) identify with. */
  readonly seller: 'vat-id-or-tax-registration' | 'vat-id' | 'no-vat-id';
  /** BR-AE-02..04, BR-IC-02..04, BR-O-02..04: what the buyer must (or must not) identify with. */
  readonly buyer: 'none' | 'vat-id-or-legal-registration' | 'vat-id' | 'no-vat-id';
}

export const VAT_CATEGORIES: Readonly<Record<VatCategoryCode, VatCategoryInfo>> = {
  S: {
    code: 'S',
    rulePrefix: 'BR-S',
    name: { de: 'Normalsatz', en: 'Standard rated' },
    rate: 'positive',
    exemptionReason: 'forbidden',
    breakdown: 'one-or-more',
    seller: 'vat-id-or-tax-registration',
    buyer: 'none',
  },
  Z: {
    code: 'Z',
    rulePrefix: 'BR-Z',
    name: { de: 'Nullsatz', en: 'Zero rated' },
    rate: 'zero',
    exemptionReason: 'forbidden',
    breakdown: 'exactly-one',
    seller: 'vat-id-or-tax-registration',
    buyer: 'none',
  },
  E: {
    code: 'E',
    rulePrefix: 'BR-E',
    name: { de: 'Steuerbefreit', en: 'Exempt from VAT' },
    rate: 'zero',
    exemptionReason: 'required',
    breakdown: 'exactly-one',
    seller: 'vat-id-or-tax-registration',
    buyer: 'none',
  },
  AE: {
    code: 'AE',
    rulePrefix: 'BR-AE',
    name: {
      de: 'Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge)',
      en: 'Reverse charge',
    },
    rate: 'zero',
    exemptionReason: 'required',
    breakdown: 'exactly-one',
    seller: 'vat-id-or-tax-registration',
    buyer: 'vat-id-or-legal-registration',
  },
  K: {
    code: 'K',
    rulePrefix: 'BR-IC',
    name: { de: 'Innergemeinschaftliche Lieferung', en: 'Intra-community supply' },
    rate: 'zero',
    exemptionReason: 'required',
    breakdown: 'exactly-one',
    seller: 'vat-id',
    buyer: 'vat-id',
  },
  G: {
    code: 'G',
    rulePrefix: 'BR-G',
    name: { de: 'Ausfuhr in ein Drittland', en: 'Export outside the EU' },
    rate: 'zero',
    exemptionReason: 'required',
    breakdown: 'exactly-one',
    seller: 'vat-id',
    buyer: 'none',
  },
  O: {
    code: 'O',
    rulePrefix: 'BR-O',
    name: { de: 'Nicht steuerbar', en: 'Not subject to VAT' },
    rate: 'absent',
    exemptionReason: 'required',
    breakdown: 'exactly-one',
    seller: 'no-vat-id',
    buyer: 'no-vat-id',
  },
};

/** True when `rate` is allowed by the category's rate rule. `undefined` means "no rate given". */
export function isRateAllowed(category: VatCategoryCode, rate: VatRate | undefined): boolean {
  switch (VAT_CATEGORIES[category].rate) {
    case 'positive':
      return rate !== undefined && rate > 0n;
    case 'zero':
      return rate === 0n;
    case 'absent':
      return rate === undefined;
  }
}

/**
 * VAT category tax amount (BT-117) = taxable amount (BT-116) x rate (BT-119) / 100, rounded once per category
 * and rate to cents, ties away from zero (BR-CO-17). `rate` is scaled by 10^2, cents by 10^2: divide by 10^4.
 */
export function vatAmountCents(taxable: Cents, rate: VatRate): Cents {
  return cents(Number(divRoundHalfAwayFromZero(BigInt(taxable) * rate, 10_000n)));
}
