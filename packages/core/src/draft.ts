import { z } from 'zod';

import { type Invoice, InvoiceSchema, PartySchema } from './contracts.js';
import { PaymentInfoSchema } from './payment.js';
import { TextSchema } from './primitives.js';

// The invoice draft is what the review screen edits (ADR-0007). It is derived from the invoice contract by
// OMITTING what a reviewer must never edit, so the two cannot drift apart:
//   - seller and payment: they are attached from tenant master data (ADR-0001), never typed or extracted
//   - number: assigned by the database at finalization
//   - currency: always EUR
// The omitted keys are rejected, not ignored: a draft that carries a seller or an IBAN does not parse.

export const InvoiceDraftSchema = InvoiceSchema.omit({
  seller: true,
  payment: true,
  number: true,
  currency: true,
});

/**
 * Seller contact (BG-6: BT-41 name, BT-42 telephone, BT-43 email). XRechnung requires all three (BR-DE-2, BR-DE-5,
 * BR-DE-6, BR-DE-7), so the master-data form asks for them. Optional here, so data written before it still parses.
 */
export const SellerContactSchema = z.strictObject({
  name: TextSchema,
  phone: TextSchema.regex(/^[+()\d\s/.-]{5,40}$/, { error: 'invalid phone number' }).refine(
    (v) => (v.match(/\d/g) ?? []).length >= 5,
    { error: 'a phone number needs at least 5 digits' },
  ),
  email: z.email().max(254),
});

/** Tenant master data: the only source of seller identity and payment instructions. */
export const TenantMasterDataSchema = z.strictObject({
  seller: PartySchema,
  payment: PaymentInfoSchema,
  contact: SellerContactSchema.optional(),
});

export type SellerContact = z.infer<typeof SellerContactSchema>;

export type InvoiceDraft = z.infer<typeof InvoiceDraftSchema>;
export type TenantMasterData = z.infer<typeof TenantMasterDataSchema>;

/**
 * Draft + master data = full invoice. Pure composition of two validated parts, so it cannot fail and does not throw.
 * The invoice number stays absent until finalization.
 */
export function buildInvoice(draft: InvoiceDraft, master: TenantMasterData): Invoice {
  return { ...draft, currency: 'EUR', seller: master.seller, payment: master.payment };
}
