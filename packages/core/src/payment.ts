import { z } from 'zod';

import { TextSchema } from './primitives.js';

// Payment instructions (BG-16) with credit transfer (BG-17). Payment details come ONLY from tenant master data,
// never from an uploaded document and never from a model (ADR-0001).
//
// Rule sources (official XRechnung validator configuration v2026-08-31, see ADR-0007):
//   BR-49    A payment instruction (BG-16) shall specify the payment means type code (BT-81).
//   BR-50    A payment account identifier (BT-84) shall be present if credit transfer information is provided.
//   BR-61    For SEPA, local or international credit transfer (BT-81), BT-84 shall be present.
//   BR-DE-1  An invoice must contain payment instructions (BG-16)               -> checks.ts
//   BR-DE-19 BT-84 shall contain a correct IBAN when BT-81 is 58 (SEPA)         -> IbanSchema
//   BR-DE-23-a BT-81 30 or 58 requires credit transfer information (BG-17)      -> `iban` is required here
// Card payments (48, 54, 55: BR-DE-24) and direct debit (59: BR-DE-25) are not supported.

/** BT-81: 30 credit transfer, 58 SEPA credit transfer. */
export const PAYMENT_MEANS_CODES = ['30', '58'] as const;
export type PaymentMeansCode = (typeof PAYMENT_MEANS_CODES)[number];

/** Canonical electronic form: no whitespace, upper case. */
export const normalizeIban = (value: string): string => value.replace(/\s+/g, '').toUpperCase();

/** IBAN length that is certain and checked in addition to the checksum: Germany has exactly 22 characters. */
const DE_IBAN_LENGTH = 22;

/**
 * ISO 13616 structure plus the ISO 7064 mod-97-10 checksum. The input is normalized first.
 * Country-specific lengths are checked for Germany only; for other countries the 15 to 34 character range and the
 * checksum apply (no register of national formats, see ADR-0007).
 */
export function isValidIban(value: string): boolean {
  const iban = normalizeIban(value);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  if (iban.startsWith('DE') && iban.length !== DE_IBAN_LENGTH) return false;
  // Move the first four characters to the end, turn letters into numbers (A=10 .. Z=35), take the remainder mod 97.
  let remainder = 0;
  for (const char of iban.slice(4) + iban.slice(0, 4)) {
    const code = char.charCodeAt(0);
    const digits = code >= 65 ? code - 55 : code - 48;
    remainder = (remainder * (digits > 9 ? 100 : 10) + digits) % 97;
  }
  return remainder === 1;
}

/** BT-84 payee IBAN, stored in canonical form. */
export const IbanSchema = z
  .string()
  .transform(normalizeIban)
  .refine(isValidIban, { error: 'invalid IBAN (ISO 13616, checksum mod 97)' });

/** BT-86 BIC: 8 or 11 characters, upper case. */
export const BicSchema = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .refine((s) => /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(s), {
    error: 'invalid BIC (8 or 11 characters)',
  });

export const PaymentInfoSchema = z.strictObject({
  /** BT-81 payment means type code. */
  meansCode: z.enum(PAYMENT_MEANS_CODES),
  /** BT-84 payment account identifier of the payee. Required: both supported codes are credit transfers. */
  iban: IbanSchema,
  /** BT-86 payment service provider identifier. */
  bic: BicSchema.optional(),
  /** BT-83 remittance information. */
  remittanceInfo: TextSchema.optional(),
  /** BT-20 payment terms. */
  paymentTerms: TextSchema.optional(),
});

export type PaymentInfo = z.infer<typeof PaymentInfoSchema>;
