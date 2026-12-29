// Public API of @durchschlag/core. FROZEN after prompt 03 (ADR-0007): later prompts may add exports, never remove
// or change them without an ADR. Explicit names only, no `export *`, so nothing leaks by accident.
// Internal helpers (parseScaledDecimal, formatScaledDecimal, formatFixedDecimal, test-fixtures) are not exported.

export const PACKAGE_NAME = '@durchschlag/core';

// Job queue contract (session 5, ADR-0012). Additive.
export { JOB_PAYLOAD_MAX_BYTES, JOB_STATUSES, JOB_TYPES, JobPayloadSchema } from './jobs.js';
export type { JobPayload, JobStatus, JobType } from './jobs.js';

export { err, ok } from './result.js';
export type { Err, Ok, Result } from './result.js';

export {
  divRoundHalfAwayFromZero,
  formatPrice,
  formatQuantity,
  formatVatRate,
  parsePrice,
  parseQuantity,
  parseVatRate,
  PRICE_SCALE,
  QUANTITY_SCALE,
  VAT_RATE_SCALE,
  ZERO_VAT_RATE,
} from './decimal.js';
export type { DecimalError, DecimalErrorCode, Quantity, UnitPrice, VatRate } from './decimal.js';

export {
  addCents,
  cents,
  formatCents,
  formatCentsDe,
  lineNetCents,
  negateCents,
  parseCents,
  subCents,
  sumCents,
  ZERO_CENTS,
} from './money.js';
export type { Cents } from './money.js';

export { isRateAllowed, VAT_CATEGORIES, VAT_CATEGORY_CODES, vatAmountCents } from './vat.js';
export type { RateRule, VatCategoryCode, VatCategoryInfo } from './vat.js';

export { DOCUMENT_TYPE_CODES, DOCUMENT_TYPES, isCreditNote } from './document-types.js';
export type { DocumentTypeCode, DocumentTypeInfo } from './document-types.js';

export { computeTotals, lineNetAmount } from './totals.js';

export { checkInvoice, checkTotals, RULE_IDS, runChecks } from './checks.js';
export type { Finding, RuleId, Severity } from './checks.js';

export {
  allowedEvents,
  INVOICE_EVENT_TYPES,
  INVOICE_STATES,
  isImmutable,
  isTerminal,
  SIMPLE_EVENT_TYPES,
  TRANSITIONS,
  transition,
} from './state-machine.js';
export type {
  InvoiceEvent,
  InvoiceEventType,
  InvoiceState,
  SimpleEventType,
  Transition,
  TransitionError,
} from './state-machine.js';

export {
  AddressSchema,
  CentsSchema,
  CountryCodeSchema,
  DeliverySchema,
  DocumentAdjustmentSchema,
  DocumentTypeCodeSchema,
  InvoiceEventSchema,
  InvoiceLineSchema,
  InvoiceSchema,
  InvoiceStateSchema,
  isValidIsoDate,
  IsoDateSchema,
  LineAdjustmentSchema,
  PartySchema,
  PeriodSchema,
  PrecedingInvoiceSchema,
  QuantitySchema,
  TotalsSchema,
  UnitPriceSchema,
  VatBreakdownSchema,
  VatCategoryCodeSchema,
  VatExemptionSchema,
  VatInfoSchema,
  VatRateSchema,
} from './contracts.js';
export {
  BicSchema,
  IbanSchema,
  isValidIban,
  normalizeIban,
  PAYMENT_MEANS_CODES,
  PaymentInfoSchema,
} from './payment.js';
export type { PaymentInfo, PaymentMeansCode } from './payment.js';

export {
  buildInvoice,
  InvoiceDraftSchema,
  SellerContactSchema,
  TenantMasterDataSchema,
} from './draft.js';
export type { InvoiceDraft, SellerContact, TenantMasterData } from './draft.js';

export {
  INVITE_DAYS,
  LOGIN_LINK_SECONDS,
  LOGIN_RATE_LIMITS,
  SESSION_ABSOLUTE_SECONDS,
  SESSION_IDLE_SECONDS,
  STEP_UP_RETURN_PATHS,
  STEP_UP_SECONDS,
} from './auth-policy.js';

export { ACTION_LEVEL, ACTIONS, can, ROLE_MATRIX, ROLES } from './roles.js';
export type { Action, Role } from './roles.js';

export { DEMO_LIMITS, DEMO_WATERMARK } from './demo.js';

export { isValidTaxNumber, isValidVatId, normalizeVatId } from './tax-ids.js';

export {
  ExtractedAdjustmentSchema,
  ExtractedBuyerSchema,
  ExtractedLineSchema,
  ExtractionResultSchema,
} from './extraction.js';
export type {
  ExtractedAdjustment,
  ExtractedBuyer,
  ExtractedLine,
  ExtractionResult,
} from './extraction.js';

export type {
  Address,
  DocumentAdjustment,
  Invoice,
  InvoiceInput,
  InvoiceLine,
  LineAdjustment,
  Party,
  PrecedingInvoice,
  Totals,
  VatBreakdown,
  VatExemption,
  VatInfo,
} from './contracts.js';

export { INTAKE_ERROR_CODES, INTAKE_LIMITS, INTAKE_MIME, isIntakeErrorCode } from './intake.js';
export type { IntakeErrorCode, IntakeFileType } from './intake.js';

// Document text model and extraction provenance (session 6, ADR-0014). Additive.
export {
  CONFIDENCE_REASONS,
  EMPTY_PRINTED_TOTALS,
  EXTRACTION_ERROR_CODES,
  EXTRACTION_TIERS,
  ExtractionProvenanceSchema,
  FIELD_SOURCES,
  FieldProvenanceSchema,
  isExtractionErrorCode,
  PrintedTotalsSchema,
  TEXT_MODEL_LIMITS,
  TextBlockSchema,
  TextCellSchema,
  textModelLimitCode,
  TextModelSchema,
  TextTableSchema,
} from './text-model.js';
export type {
  ConfidenceReason,
  ExtractionErrorCode,
  ExtractionProvenance,
  ExtractionTier,
  FieldProvenance,
  FieldSource,
  PrintedTotals,
  TextBlock,
  TextCell,
  TextModel,
  TextTable,
} from './text-model.js';

export {
  checkFinalizeDates,
  DATE_RULE_IDS,
  hasServiceDate,
  SERVICE_DATE_NOTE,
} from './date-checks.js';
export type { DateFinding, DateRuleId } from './date-checks.js';

export { germanToday } from './date-checks.js';
export {
  VALIDATION_STAGES,
  ValidationFindingSchema,
  ValidationFindingsSchema,
} from './validation.js';
export type { ValidationFinding, ValidationStage } from './validation.js';

export { isLeitwegId, wantsXrechnung, xrechnungOffer } from './target-format.js';
export type { XRechnungOffer } from './target-format.js';

// Plans and entitlements (session 7.4, ADR-0019). Additive.
export {
  effectivePlan,
  GRACE_DAYS,
  graceEndsAt,
  PLAN_IDS,
  planOfLookupKey,
  PLANS,
  SUBSCRIPTION_STATUSES,
} from './plans.js';
export type { Plan, PlanId, SubscriptionState, SubscriptionStatus } from './plans.js';

// Customer register and Skonto (session 7b.1, ADR-0020). Additive.
export { CustomerSchema, customerMatchKey, matchCustomer, REFERENCE_KINDS } from './customers.js';
export type { Customer, MatchCandidate, ReferenceKind } from './customers.js';
export { checkLeitwegId, leitwegCheckDigits, normalizeLeitwegId } from './leitweg.js';
export type { LeitwegProblem } from './leitweg.js';
export {
  addDays,
  checkSkonto,
  skontoAmount,
  SKONTO_MAX_LEVELS,
  skontoLine,
  SkontoLevelSchema,
  SkontoPercentSchema,
  SkontoSchema,
  skontoSentence,
} from './skonto.js';
export type { SkontoFinding, SkontoLevel, SkontoRuleId } from './skonto.js';

// Incoming e-invoices (session 7b.2, ADR-0021). Additive.
export {
  INCOMING_DIFFERENCES,
  INCOMING_MAX_LINES,
  INCOMING_MAX_XML_BYTES,
  INCOMING_OUTCOMES,
  INCOMING_REFUSAL_CODES,
  INCOMING_STATUSES,
  INCOMING_SYNTAXES,
  INCOMING_VERDICTS,
  INCOMING_WARNING_CODES,
  IncomingAccountSchema,
  IncomingAdjustmentSchema,
  IncomingDecimalSchema,
  IncomingInvoiceSchema,
  IncomingLineSchema,
  IncomingPartySchema,
  IncomingProblemSchema,
  IncomingSkontoSchema,
  IncomingTotalsSchema,
  IncomingVatGroupSchema,
  IncomingWarningSchema,
  isIncomingRefusalCode,
} from './incoming.js';
export type {
  IncomingAccount,
  IncomingAdjustment,
  IncomingDifference,
  IncomingInvoice,
  IncomingLine,
  IncomingOutcome,
  IncomingParty,
  IncomingProblem,
  IncomingRefusalCode,
  IncomingSkonto,
  IncomingStatus,
  IncomingSyntax,
  IncomingTotals,
  IncomingVatGroup,
  IncomingVerdict,
  IncomingWarning,
  IncomingWarningCode,
} from './incoming.js';
export { checkIncomingTotals, incomingCents, parseSkontoTerms } from './incoming-checks.js';
export type { IncomingTotalDifference, IncomingTotalsCheck } from './incoming-checks.js';
export { incomingIbans, incomingWarnings } from './incoming-warnings.js';
export type { IncomingContext } from './incoming-warnings.js';
export { errorName, LOG_FIELD_NAMES, logLine, safeLogFields } from './log-fields.js';
export type { LogFields, LogLevel } from './log-fields.js';
