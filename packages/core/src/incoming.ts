import { z } from 'zod';

import { IsoDateSchema } from './contracts.js';

// Incoming e-invoices (ADR-0021): what was READ from a document somebody else wrote. It is deliberately not the
// strict InvoiceSchema: a received invoice may carry another currency, another type code, more decimals or a value
// that cannot be read at all. Nothing here is corrected or guessed. A value that is missing is null; a value that is
// there but cannot be read is null AND listed in `problems`.

/** Largest XML of an incoming invoice, as bytes. A PDF attachment obeys it too. */
export const INCOMING_MAX_XML_BYTES = 5 * 1024 * 1024;
export const INCOMING_MAX_LINES = 1000;

export const INCOMING_SYNTAXES = ['cii', 'ubl'] as const;
export type IncomingSyntax = (typeof INCOMING_SYNTAXES)[number];

export const INCOMING_STATUSES = ['received', 'checked', 'paid'] as const;
export type IncomingStatus = (typeof INCOMING_STATUSES)[number];

/**
 * The validator's answer. `not_checkable`: KoSIT has no scenario for this profile (for example Factur-X EXTENDED),
 * which is not a statement about the invoice. `unavailable`: KoSIT could not be reached. `pending` is the state
 * before any answer and is never stored as an answer.
 */
export const INCOMING_VERDICTS = [
  'pending',
  'valid',
  'invalid',
  'not_checkable',
  'unavailable',
] as const;
export type IncomingVerdict = (typeof INCOMING_VERDICTS)[number];

export const INCOMING_OUTCOMES = ['pending', 'recorded', 'duplicate', 'refused'] as const;
export type IncomingOutcome = (typeof INCOMING_OUTCOMES)[number];

/** Why a file was not recorded as an invoice. Codes are stable: add, never rename. */
export const INCOMING_REFUSAL_CODES = [
  // upload request
  'file_empty',
  'file_too_large',
  'type_not_allowed',
  'pdf_malformed',
  'pdf_encrypted',
  // receive job
  'pdf_no_xml',
  'pdf_two_invoices',
  'pdf_attachment_name',
  'pdf_unreadable',
  'attachment_too_large',
  'xml_encoding',
  'xml_doctype',
  'xml_malformed',
  'not_an_invoice',
  'processing_failed',
] as const;
export type IncomingRefusalCode = (typeof INCOMING_REFUSAL_CODES)[number];

export const isIncomingRefusalCode = (value: unknown): value is IncomingRefusalCode =>
  typeof value === 'string' && (INCOMING_REFUSAL_CODES as readonly string[]).includes(value);

/** How a second file with the same seller VAT ID and invoice number differs from the recorded one. */
export const INCOMING_DIFFERENCES = ['iban', 'payable', 'issueDate', 'dueDate', 'content'] as const;
export type IncomingDifference = (typeof INCOMING_DIFFERENCES)[number];

export const INCOMING_WARNING_CODES = [
  'bank_changed',
  'iban_invalid',
  'first_from_seller',
  'payee_differs',
  'buyer_name_differs',
  'buyer_vat_differs',
  'possible_duplicate',
  'extra_attachments',
  'profile_incomplete',
] as const;
export type IncomingWarningCode = (typeof INCOMING_WARNING_CODES)[number];

export const IncomingWarningSchema = z.strictObject({
  code: z.enum(INCOMING_WARNING_CODES),
  /** Values to show with the warning, such as the old and the new IBAN. Never logged. */
  detail: z.record(z.string().max(30), z.string().max(300)).optional(),
});
export type IncomingWarning = z.infer<typeof IncomingWarningSchema>;

const Text = z.string().max(2000);
const OptionalText = Text.nullable();
/** A decimal exactly as the document wrote it, in machine format. */
export const IncomingDecimalSchema = z.string().regex(/^-?\d{1,15}(\.\d{1,10})?$/);
const Decimal = IncomingDecimalSchema.nullable();
const Date_ = IsoDateSchema.nullable();

export const IncomingPartySchema = z.strictObject({
  name: OptionalText,
  vatId: OptionalText,
  taxNumber: OptionalText,
  street: OptionalText,
  postalCode: OptionalText,
  city: OptionalText,
  country: OptionalText,
  email: OptionalText,
  phone: OptionalText,
  contact: OptionalText,
});
export type IncomingParty = z.infer<typeof IncomingPartySchema>;

export const IncomingAdjustmentSchema = z.strictObject({
  /** True: a charge (adds). False: an allowance (subtracts). */
  charge: z.boolean(),
  amount: Decimal,
  reason: OptionalText,
  category: OptionalText,
  rate: Decimal,
});
export type IncomingAdjustment = z.infer<typeof IncomingAdjustmentSchema>;

export const IncomingLineSchema = z.strictObject({
  id: OptionalText,
  name: OptionalText,
  description: OptionalText,
  quantity: Decimal,
  unitCode: OptionalText,
  unitPrice: Decimal,
  /** BT-149: the number of units the price is for. Null means 1. */
  baseQuantity: Decimal,
  adjustments: z.array(IncomingAdjustmentSchema).max(50),
  netAmount: Decimal,
  category: OptionalText,
  rate: Decimal,
});
export type IncomingLine = z.infer<typeof IncomingLineSchema>;

export const IncomingVatGroupSchema = z.strictObject({
  category: OptionalText,
  rate: Decimal,
  taxable: Decimal,
  tax: Decimal,
  exemptionReason: OptionalText,
});
export type IncomingVatGroup = z.infer<typeof IncomingVatGroupSchema>;

export const IncomingTotalsSchema = z.strictObject({
  lineTotal: Decimal,
  allowanceTotal: Decimal,
  chargeTotal: Decimal,
  taxExclusive: Decimal,
  taxTotal: Decimal,
  taxInclusive: Decimal,
  prepaid: Decimal,
  rounding: Decimal,
  payable: Decimal,
});
export type IncomingTotals = z.infer<typeof IncomingTotalsSchema>;

export const IncomingSkontoSchema = z.strictObject({
  days: z.number().int().min(0).max(3650),
  percent: IncomingDecimalSchema,
  /** BASISBETRAG: the base, when it is not the amount due. */
  base: Decimal,
});
export type IncomingSkonto = z.infer<typeof IncomingSkontoSchema>;

export const IncomingAccountSchema = z.strictObject({
  iban: Text,
  bic: OptionalText,
  holder: OptionalText,
});
export type IncomingAccount = z.infer<typeof IncomingAccountSchema>;

export const IncomingProblemSchema = z.strictObject({
  /** Path of the field, such as `totals.payable` or `lines[2].quantity`. */
  field: z.string().max(80),
  code: z.enum(['unreadable', 'truncated']),
});
export type IncomingProblem = z.infer<typeof IncomingProblemSchema>;

export const IncomingInvoiceSchema = z.strictObject({
  syntax: z.enum(INCOMING_SYNTAXES),
  /** CustomizationID (BT-24), as written. */
  profile: OptionalText,
  number: OptionalText,
  typeCode: OptionalText,
  creditNote: z.boolean(),
  issueDate: Date_,
  dueDate: Date_,
  deliveryDate: Date_,
  currency: OptionalText,
  buyerReference: OptionalText,
  orderReference: OptionalText,
  seller: IncomingPartySchema,
  buyer: IncomingPartySchema,
  /** BG-10: only when somebody else than the seller is to be paid. */
  payeeName: OptionalText,
  lines: z.array(IncomingLineSchema).max(INCOMING_MAX_LINES),
  adjustments: z.array(IncomingAdjustmentSchema).max(100),
  vatGroups: z.array(IncomingVatGroupSchema).max(100),
  totals: IncomingTotalsSchema,
  accounts: z.array(IncomingAccountSchema).max(10),
  paymentMeansCode: OptionalText,
  paymentReference: OptionalText,
  /** BT-20, as written. */
  paymentTerms: OptionalText,
  skonto: z.array(IncomingSkontoSchema).max(10),
  notes: z.array(Text).max(50),
  problems: z.array(IncomingProblemSchema).max(100),
  /** Field path to the number of the XML element it was read from (document order), for the X-ray view. */
  sources: z.record(z.string().max(80), z.number().int().min(0)),
});
export type IncomingInvoice = z.infer<typeof IncomingInvoiceSchema>;
