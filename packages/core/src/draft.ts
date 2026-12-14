import { z } from 'zod';

import { type Invoice, InvoiceSchema, PartySchema } from './contracts.js';
import { PaymentInfoSchema } from './payment.js';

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

/** Tenant master data: the only source of seller identity and payment instructions. */
export const TenantMasterDataSchema = z.strictObject({
  seller: PartySchema,
  payment: PaymentInfoSchema,
});

export type InvoiceDraft = z.infer<typeof InvoiceDraftSchema>;
export type TenantMasterData = z.infer<typeof TenantMasterDataSchema>;

/**
 * Draft + master data = full invoice. Pure composition of two validated parts, so it cannot fail and does not throw.
 * The invoice number stays absent until finalization.
 */
export function buildInvoice(draft: InvoiceDraft, master: TenantMasterData): Invoice {
  return { ...draft, currency: 'EUR', seller: master.seller, payment: master.payment };
}
