import { z } from 'zod';

import { AddressSchema } from './contracts.js';
import { checkLeitwegId } from './leitweg.js';
import { TextSchema } from './primitives.js';
import { SkontoSchema } from './skonto.js';
import { isValidVatId, normalizeVatId } from './tax-ids.js';

// The customer register (ADR-0020): the company's own record of a buyer. It is the source a person picks buyer data
// from; nothing in it reaches an invoice without that choice.

export const REFERENCE_KINDS = ['leitweg', 'own'] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];

export const CustomerSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(300),
    address: AddressSchema,
    vatId: z
      .string()
      .transform(normalizeVatId)
      .refine(isValidVatId, { error: 'invalid VAT identifier' })
      .optional(),
    /** Buyer electronic address (BT-49): needed for XRechnung. */
    email: z.email().max(254).optional(),
    /** BT-10: a Leitweg-ID or the buyer's own reference, as `referenceKind` says. */
    buyerReference: TextSchema.max(200).optional(),
    referenceKind: z.enum(REFERENCE_KINDS).optional(),
    defaultFormat: z.enum(['zugferd', 'xrechnung']),
    /** Due date = issue date + this many days. */
    paymentDays: z.number().int().min(0).max(365).optional(),
    paymentTerms: TextSchema.max(500)
      .regex(/^[^#]*$/, { error: 'must not contain #' })
      .optional(),
    skonto: SkontoSchema,
  })
  .superRefine((c, ctx) => {
    const issue = (path: string, message: string): void => {
      ctx.addIssue({ code: 'custom', path: [path], message });
    };
    if ((c.buyerReference === undefined) !== (c.referenceKind === undefined)) {
      issue('buyerReference', 'a reference and its kind come together');
    }
    if (c.referenceKind === 'leitweg') {
      if (checkLeitwegId(c.buyerReference ?? '') !== undefined)
        issue('buyerReference', 'invalid Leitweg-ID');
      if (c.defaultFormat !== 'xrechnung') issue('defaultFormat', 'a Leitweg-ID means XRechnung');
      if (c.email === undefined) issue('email', 'XRechnung needs the buyer email');
    }
  });

export type Customer = z.infer<typeof CustomerSchema>;

/** The name folded for comparison: case, umlauts, accents, spacing and punctuation do not count. */
export function customerMatchKey(name: string): string {
  return name
    .toLowerCase()
    .replaceAll('ä', 'ae')
    .replaceAll('ö', 'oe')
    .replaceAll('ü', 'ue')
    .replaceAll('ß', 'ss')
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

export interface MatchCandidate {
  readonly id: string;
  readonly matchKey: string;
  readonly postalCode: string;
  readonly vatId: string | undefined;
}

/**
 * The one customer an extracted or typed buyer points at: same VAT identifier, or else the same folded name and post
 * code. Undefined when none or several fit. It is only ever a suggestion.
 */
export function matchCustomer(
  buyer: { readonly name: string; readonly postalCode: string; readonly vatId: string },
  candidates: readonly MatchCandidate[],
): string | undefined {
  const only = (list: readonly MatchCandidate[]) => (list.length === 1 ? list[0]?.id : undefined);
  const vatId = normalizeVatId(buyer.vatId);
  if (vatId !== '') {
    const byVat = candidates.filter((c) => c.vatId === vatId);
    if (byVat.length > 0) return only(byVat);
  }
  const key = customerMatchKey(buyer.name);
  const postalCode = buyer.postalCode.trim();
  if (key === '' || postalCode === '') return undefined;
  return only(candidates.filter((c) => c.matchKey === key && c.postalCode === postalCode));
}
