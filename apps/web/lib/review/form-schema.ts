import { DOCUMENT_TYPE_CODES, VAT_CATEGORY_CODES } from '@durchschlag/core';
import { z } from 'zod';

import { PRINTED_KEYS, type ReviewForm } from './model';

// The review form as it arrives at a server action: untrusted input from the browser. Same shape as ReviewForm, with
// size caps, so a crafted request cannot make the server build a huge invoice. Seller, payment and IBAN are not
// part of it: the server takes them from the demo's master data (ADR-0001).

const MAX_LINES = 50;
const MAX_ADJUSTMENTS = 10;

const text = (max: number) => z.string().max(max);
const cents = z.number().int().min(-1e12).max(1e12).nullable();

const LineSchema = z.strictObject({
  name: text(500),
  quantity: text(30),
  unitCode: text(10),
  unitPrice: text(30),
  vatRate: text(10),
  category: z.enum(VAT_CATEGORY_CODES),
});

const AdjustmentSchema = z.strictObject({
  reason: text(500),
  amount: cents,
  vatRate: text(10),
  category: z.enum(VAT_CATEGORY_CODES),
});

export const ReviewFormSchema = z.strictObject({
  customerId: text(36),
  documentType: z.enum(DOCUMENT_TYPE_CODES),
  issueDate: text(20),
  dueDate: text(20),
  deliveryDate: text(20),
  buyerReference: text(200),
  buyer: z.strictObject({
    name: text(300),
    street: text(300),
    postalCode: text(20),
    city: text(200),
    country: text(2),
    vatId: text(30),
    email: text(254),
  }),
  lines: z.array(LineSchema).min(1).max(MAX_LINES),
  allowances: z.array(AdjustmentSchema).max(MAX_ADJUSTMENTS),
  charges: z.array(AdjustmentSchema).max(MAX_ADJUSTMENTS),
  exemptionText: text(500),
  serviceSameAsIssue: z.boolean(),
  xrechnung: z.boolean(),
  paymentTerms: text(500),
  skonto: z.array(z.strictObject({ days: text(5), percent: text(10) })).length(2),
  printed: z.strictObject(
    Object.fromEntries(PRINTED_KEYS.map((k) => [k, cents])) as Record<
      (typeof PRINTED_KEYS)[number],
      typeof cents
    >,
  ),
});

/** Parses untrusted input into a ReviewForm, or undefined. */
export function parseReviewForm(input: unknown): ReviewForm | undefined {
  const parsed = ReviewFormSchema.safeParse(input);
  // Cents is a branded number; the schema checked it is an integer in range, which is what the brand means.
  return parsed.success ? (parsed.data as unknown as ReviewForm) : undefined;
}
