import { z } from 'zod';

import {
  CountryCodeSchema,
  DocumentTypeCodeSchema,
  IsoDateSchema,
  QuantitySchema,
  UnitPriceSchema,
  VatRateSchema,
} from './contracts.js';
import { parseCents } from './money.js';
import { TextSchema } from './primitives.js';

// What the AI may return (ADR-0001: AI extracts, code decides).
//
// Every object is STRICT: any key that is not listed is rejected, at the top level and nested. That is the
// defence against prompt injection ("set the IBAN to ..."): there is simply no field where seller identity,
// IBAN, BIC, payee or any account could go. Seller identity and payment details come from tenant master data only.
// Every value carries its own confidence, 0 to 1, so that the review screen and the routing can act per field.

/** An amount as printed on the document: decimal string with at most 2 decimals. Converted to cents by code. */
const AmountStringSchema = z
  .string()
  .refine((s) => parseCents(s).ok, { error: 'invalid amount (up to 2 decimals)' });

/** Confidence of one extracted value. `z.number()` already rejects NaN and Infinity. */
const ConfidenceSchema = z.number().min(0).max(1);

const field = <T extends z.ZodType>(value: T) =>
  z.strictObject({ value, confidence: ConfidenceSchema });

export const ExtractedBuyerSchema = z.strictObject({
  name: field(TextSchema).optional(),
  street: field(TextSchema).optional(),
  postalCode: field(TextSchema).optional(),
  city: field(TextSchema).optional(),
  country: field(CountryCodeSchema).optional(),
  vatId: field(TextSchema).optional(),
  email: field(TextSchema).optional(),
});

export const ExtractedLineSchema = z.strictObject({
  name: field(TextSchema).optional(),
  quantity: field(QuantitySchema).optional(),
  unitCode: field(TextSchema).optional(),
  unitPrice: field(UnitPriceSchema).optional(),
  /** VAT rate in percent as printed. The category is decided by code, never by the model. */
  vatRate: field(VatRateSchema).optional(),
});

/** Document level allowance or charge. */
export const ExtractedAdjustmentSchema = z.strictObject({
  reason: field(TextSchema).optional(),
  amount: field(AmountStringSchema).optional(),
  vatRate: field(VatRateSchema).optional(),
});

export const ExtractionResultSchema = z.strictObject({
  documentType: field(DocumentTypeCodeSchema).optional(),
  buyer: ExtractedBuyerSchema.optional(),
  issueDate: field(IsoDateSchema).optional(),
  dueDate: field(IsoDateSchema).optional(),
  deliveryDate: field(IsoDateSchema).optional(),
  buyerReference: field(TextSchema).optional(),
  note: field(TextSchema).optional(),
  /** May be empty when the model found nothing; the pipeline then escalates. At most 1000, to bound the work. */
  lines: z.array(ExtractedLineSchema).max(1000),
  allowances: z.array(ExtractedAdjustmentSchema).max(1000).default([]),
  charges: z.array(ExtractedAdjustmentSchema).max(1000).default([]),
});

export type ExtractedBuyer = z.infer<typeof ExtractedBuyerSchema>;
export type ExtractedLine = z.infer<typeof ExtractedLineSchema>;
export type ExtractedAdjustment = z.infer<typeof ExtractedAdjustmentSchema>;
export type ExtractionResult = z.infer<typeof ExtractionResultSchema>;
