import { z } from 'zod';

import { parsePrice, parseQuantity, parseVatRate } from './decimal.js';
import { DOCUMENT_TYPE_CODES } from './document-types.js';
import { cents as toCents } from './money.js';
import { PaymentInfoSchema } from './payment.js';
import { TextSchema } from './primitives.js';
import { SkontoSchema } from './skonto-schema.js';
import { INVOICE_STATES, SIMPLE_EVENT_TYPES } from './state-machine.js';
import { VAT_CATEGORY_CODES } from './vat.js';

// Contracts: the shapes every other package builds on (FROZEN after prompt 03, see ADR-0007).
// Decimals travel as strings ("4.50"), money as integer cents, dates as "YYYY-MM-DD".

const Text = TextSchema;

/** Integer cents. Parsing yields the branded `Cents` type; floats and strings are rejected. */
export const CentsSchema = z
  .number()
  .refine(Number.isSafeInteger, { error: 'amount must be an integer number of cents' })
  .transform((n) => toCents(n));

const daysInMonth = (year: number, month: number): number => {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
};

/** Calendar date without a clock: pure, no `Date`. */
export function isValidIsoDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

export const IsoDateSchema = z
  .string()
  .refine(isValidIsoDate, { error: 'expected a calendar date YYYY-MM-DD' });

export const CountryCodeSchema = z
  .string()
  .regex(/^[A-Z]{2}$/, 'expected ISO 3166-1 alpha-2, upper case');

/** Quantity (BT-129): up to 4 decimals. */
export const QuantitySchema = z
  .string()
  .refine((s) => parseQuantity(s).ok, { error: 'invalid quantity (up to 4 decimals)' });
/** Item net price (BT-146): up to 4 decimals. */
export const UnitPriceSchema = z
  .string()
  .refine((s) => parsePrice(s).ok, { error: 'invalid price (up to 4 decimals)' });
/** VAT rate in percent: up to 2 decimals, not negative. */
export const VatRateSchema = z
  .string()
  .refine((s) => parseVatRate(s).ok, { error: 'invalid VAT rate (percent, up to 2 decimals)' });

export const VatCategoryCodeSchema = z.enum(VAT_CATEGORY_CODES);
export const DocumentTypeCodeSchema = z.enum(DOCUMENT_TYPE_CODES);

/** Category and rate of a line (BT-151, BT-152) or a document level allowance or charge (BT-95/96, BT-102/103). */
export const VatInfoSchema = z.strictObject({
  category: VatCategoryCodeSchema,
  rate: VatRateSchema.optional(),
});

export const AddressSchema = z.strictObject({
  street: Text,
  postalCode: Text,
  city: Text,
  country: CountryCodeSchema,
});

export const PartySchema = z.strictObject({
  name: Text,
  address: AddressSchema,
  /** VAT identifier with country prefix (BT-31 seller, BT-48 buyer). */
  vatId: Text.optional(),
  /** Seller tax registration identifier (BT-32), in Germany the Steuernummer. */
  taxRegistrationId: Text.optional(),
  /** Legal registration identifier (BT-30 seller, BT-47 buyer), e.g. Handelsregisternummer. */
  legalRegistrationId: Text.optional(),
  /** Other seller identifier (BT-29). */
  identifier: Text.optional(),
  email: Text.optional(),
});

/** Allowance or charge on an invoice line (BG-27, BG-28). */
export const LineAdjustmentSchema = z.strictObject({
  amount: CentsSchema,
  reason: Text.optional(),
  reasonCode: Text.optional(),
});

/** Document level allowance or charge (BG-20, BG-21). */
export const DocumentAdjustmentSchema = z.strictObject({
  amount: CentsSchema,
  reason: Text.optional(),
  reasonCode: Text.optional(),
  vat: VatInfoSchema,
});

export const InvoiceLineSchema = z.strictObject({
  id: Text,
  name: Text,
  quantity: QuantitySchema,
  /** UN/ECE Recommendation 20 unit code, e.g. H87 (piece), C62 (one), HUR (hour). */
  unitCode: Text,
  unitPrice: UnitPriceSchema,
  vat: VatInfoSchema,
  allowances: z.array(LineAdjustmentSchema).default([]),
  charges: z.array(LineAdjustmentSchema).default([]),
});

/** Why no VAT is charged (BT-120, BT-121), per VAT category of the breakdown. */
export const VatExemptionSchema = z.strictObject({
  category: z.enum(['E', 'AE', 'K', 'G', 'O']),
  code: Text.optional(),
  text: Text.optional(),
});

export const DeliverySchema = z.strictObject({
  /** Actual delivery date (BT-72). */
  date: IsoDateSchema.optional(),
  /** Deliver-to country code (BT-80). */
  country: CountryCodeSchema.optional(),
});

/** Invoicing period (BG-14). */
export const PeriodSchema = z.strictObject({
  start: IsoDateSchema.optional(),
  end: IsoDateSchema.optional(),
});

/**
 * Preceding invoice reference (BG-3): the invoice that a credit note or correction refers to. § 31 Abs. 5 UStDV
 * requires a correcting document to refer "spezifisch und eindeutig" to the invoice it corrects (ADR-0007).
 */
export const PrecedingInvoiceSchema = z.strictObject({
  /** Preceding invoice reference (BT-25). */
  number: Text,
  /** Preceding invoice issue date (BT-26). */
  issueDate: IsoDateSchema.optional(),
});

export const InvoiceSchema = z.strictObject({
  documentType: DocumentTypeCodeSchema,
  /** Invoice number (BT-1). Absent while the invoice is a draft: it is assigned at finalization. */
  number: Text.optional(),
  issueDate: IsoDateSchema,
  dueDate: IsoDateSchema.optional(),
  currency: z.literal('EUR'),
  buyerReference: Text.optional(),
  seller: PartySchema,
  buyer: PartySchema,
  lines: z.array(InvoiceLineSchema).min(1),
  allowances: z.array(DocumentAdjustmentSchema).default([]),
  charges: z.array(DocumentAdjustmentSchema).default([]),
  exemptions: z.array(VatExemptionSchema).default([]),
  /** Paid amount (BT-113). */
  prepaid: CentsSchema.optional(),
  /** Rounding amount (BT-114), supplied, never computed. */
  roundingAmount: CentsSchema.optional(),
  delivery: DeliverySchema.optional(),
  period: PeriodSchema.optional(),
  /** Invoice note (BT-22). */
  note: Text.optional(),
  /** Invoice this document refers to (BG-3); required for a credit note (381) by packages/einvoice. Added in prompt 07. */
  precedingInvoice: PrecedingInvoiceSchema.optional(),
  /**
   * Payment instructions (BG-16). Come from tenant master data, never from a document or a model. Optional while
   * the invoice is being built; BR-DE-1 (checks) requires them for an XRechnung.
   */
  payment: PaymentInfoSchema.optional(),
  /**
   * The payment terms of THIS invoice (part of BT-20). They replace the company default in `payment.paymentTerms`.
   * Added in session 7b.1 (ADR-0020). No "#": that character marks the Skonto entries of BT-20.
   */
  paymentTerms: TextSchema.max(500)
    .regex(/^[^#]*$/, { error: 'must not contain #' })
    .optional(),
  /** Skonto levels, written into BT-20. They change no amount of the invoice. Added in session 7b.1 (ADR-0020). */
  skonto: SkontoSchema.optional(),
});

/** VAT breakdown group (BG-23): one per VAT category and rate. */
export const VatBreakdownSchema = z.strictObject({
  category: VatCategoryCodeSchema,
  /** Rate in percent (BT-119). Absent for category O. */
  rate: VatRateSchema.optional(),
  /** Taxable amount (BT-116). */
  taxable: CentsSchema,
  /** Tax amount (BT-117). */
  tax: CentsSchema,
  exemptionReasonCode: Text.optional(),
  exemptionReason: Text.optional(),
});

/** Document totals (BG-22), BT-106 to BT-115. */
export const TotalsSchema = z.strictObject({
  lineTotal: CentsSchema, // BT-106
  allowanceTotal: CentsSchema, // BT-107
  chargeTotal: CentsSchema, // BT-108
  taxExclusive: CentsSchema, // BT-109
  taxTotal: CentsSchema, // BT-110
  taxInclusive: CentsSchema, // BT-112
  prepaid: CentsSchema, // BT-113
  roundingAmount: CentsSchema, // BT-114
  payable: CentsSchema, // BT-115
  vat: z.array(VatBreakdownSchema),
});

export const InvoiceStateSchema = z.enum(INVOICE_STATES);

export const InvoiceEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('cancel'), cancellationDocumentId: Text }),
  z.strictObject({ type: z.enum(SIMPLE_EVENT_TYPES) }),
]);

export type Address = z.infer<typeof AddressSchema>;
export type Party = z.infer<typeof PartySchema>;
export type VatInfo = z.infer<typeof VatInfoSchema>;
export type LineAdjustment = z.infer<typeof LineAdjustmentSchema>;
export type DocumentAdjustment = z.infer<typeof DocumentAdjustmentSchema>;
export type InvoiceLine = z.infer<typeof InvoiceLineSchema>;
export type VatExemption = z.infer<typeof VatExemptionSchema>;
export type PrecedingInvoice = z.infer<typeof PrecedingInvoiceSchema>;
/** A validated invoice (parse output): amounts are `Cents`, optional lists are present. */
export type Invoice = z.infer<typeof InvoiceSchema>;
/** What a caller may pass in (parse input): lists may be omitted. */
export type InvoiceInput = z.input<typeof InvoiceSchema>;
export type VatBreakdown = z.infer<typeof VatBreakdownSchema>;
export type Totals = z.infer<typeof TotalsSchema>;
