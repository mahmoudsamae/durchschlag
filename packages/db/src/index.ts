// Public API of @durchschlag/db (ADR-0008). Server code only. The one way to query is `withTenant`; no pool, client
// or connection string is exported. Migrations and bootstrap are operator commands (src/cli.ts), not exported.

export const PACKAGE_NAME = '@durchschlag/db';

export { closeDb, createDb, sharedDb, withTenant } from './db.js';
export type { Db, TenantContext, Tx } from './db.js';

export { finalizeInvoice, getInvoice, InvalidDraftError, insertInvoice } from './invoices.js';
export type { InvoiceRecord, InvoiceTotals } from './invoices.js';

export {
  AUDIT_GENESIS_HASH,
  auditHead,
  canonicalEvent,
  canonicalPayload,
  hashEvent,
  listIncomingAudit,
  listInvoiceAudit,
  listRecentAudit,
  readAuditChain,
  recordDownload,
  verifyAuditChain,
  verifyTenantAudit,
} from './audit.js';
export type { AuditActorKind, AuditEvent, AuditHead, ChainVerdict } from './audit.js';

export {
  confirmReview,
  createCorrection,
  createReissue,
  FINALIZE_REFUSALS,
  FinalizeRefusedError,
  finalizeRefusal,
  getArtifact,
  getInvoiceLinks,
  getNumberRanges,
  insertArtifact,
  latestValidation,
  listArtifacts,
  markSent,
  peekNextNumber,
  rangePrefix,
  readMasterForValidation,
  recordValidation,
  retryArtifacts,
  retryValidation,
  returnToReview,
  saveReviewDraft,
  setArtifactsStatus,
  setRangePrefix,
  setRangeStart,
  settleValidation,
} from './finalize.js';
export type {
  ArtifactRecord,
  FinalizeRefusal,
  InvoiceLinks,
  NumberRanges,
  RangeChange,
  ValidationRecord,
} from './finalize.js';

export { createWorkerDb, enqueueJob, readJob, registerDocument } from './queue.js';
export type {
  ClaimedJob,
  DocumentInput,
  EnqueueInput,
  EnqueueResult,
  FailOptions,
  JobData,
  JobContext,
  JobLease,
  RegisterDocumentResult,
  WorkerDb,
} from './queue.js';

export {
  convertDedupeKey,
  createIntakeInvoice,
  getIntakeStatus,
  intakeInvoiceOf,
  readDocument,
  setInvoiceStatus,
} from './intake.js';
export type { DocumentRecord, IntakeInvoice, IntakeStatus } from './intake.js';

export {
  enqueueExtract,
  deleteTemplate,
  findTemplate,
  insertExtraction,
  latestExtraction,
  listTemplates,
  saveTemplate,
  setInvoiceExtraction,
  setInvoicePrintedNumber,
} from './extraction.js';
export type { ExtractionRecord, NewExtraction, TemplateRecord } from './extraction.js';

export { findAiCall, insertAiCall, listAiCalls, monthUsage, reserveAi, settleAi } from './ai.js';
export type { AiCallInput, AiCallRecord, MonthUsage } from './ai.js';

export {
  DEMO_MASTER_DATA,
  DEMO_TENANT_ID,
  DEMO_TENANT_NAME,
  DEMO_USER_EMAIL,
  DEMO_USER_ID,
} from './seed-demo.js';

export {
  acceptInvite,
  changeRole,
  createInvite,
  createTenant,
  getMasterData,
  InvalidMasterDataError,
  isLastOwnerError,
  leaveCompany,
  myTenants,
  paymentAudit,
  pendingInvites,
  removeMember,
  requestLogin,
  resendInvite,
  resolveSession,
  revokeAllSessions,
  revokeSession,
  saveMasterData,
  signIn,
  switchSession,
  team,
  withdrawInvite,
} from './auth.js';
export type {
  LoginRequest,
  MyTenant,
  PaymentAuditEntry,
  PendingInvite,
  RateLimits,
  Role,
  SessionInfo,
  TeamMember,
} from './auth.js';
export {
  demoSandbox,
  endDemo,
  finishDemoSeed,
  releaseDemoUpload,
  startDemo,
  takeDemoSlot,
  takeSeedSlot,
} from './demo.js';
export type { DemoSandbox, SeedSlot, StartDemoResult } from './demo.js';
export { hashToken, isTokenShaped, newToken } from './tokens.js';
export { createMailDb } from './outbox.js';
export type { MailDb, OutboxMail } from './outbox.js';

export {
  dashboardStats,
  documentUploadInfo,
  findDuplicateInvoices,
  LIST_PAGE_SIZE,
  LIST_SORTS,
  listInvoices,
} from './lists.js';
export type {
  DashboardStats,
  DuplicateHit,
  InvoiceListPage,
  InvoiceListQuery,
  InvoiceListRow,
  ListSort,
} from './lists.js';

export {
  EXPORT_KINDS,
  EXPORT_MAX_BYTES,
  EXPORT_MAX_INVOICES,
  EXPORT_STATUSES,
  ExportRefusedError,
  getExport,
  listExportInvoiceIds,
  listExports,
  markExportFailed,
  markExportReady,
  markExportRunning,
  recordExportDownload,
  recordExportFailure,
  requestExport,
  storageKeyReferenced,
} from './exports.js';
export type { ExportKind, ExportRecord, ExportStatus } from './exports.js';

export {
  applySubscription,
  beginBillingSync,
  finalizedThisMonth,
  getStripeCustomer,
  getSubscription,
  hitAiLimit,
  linkStripeCustomer,
  lockUsage,
  receiveStripeEvent,
  recordAiLimit,
  recordBillingEvent,
  seatsUsed,
} from './billing.js';
export type { BillingAuditEvent, ReceiveResult, SubscriptionRecord } from './billing.js';

export {
  enqueueIncomingValidate,
  findRecordedInvoice,
  getIncoming,
  getIncomingFile,
  readIncomingFile,
  INCOMING_PAGE_SIZE,
  insertIncoming,
  insertIncomingValidation,
  latestIncomingValidation,
  listExportIncoming,
  listIncoming,
  listIncomingRepeats,
  lockIncomingReceipt,
  recheckIncoming,
  recordIncomingDownload,
  recordIncomingViewed,
  registerIncoming,
  sellerHistory,
  setIncomingStatus,
  settleIncomingFile,
} from './incoming.js';
export type {
  IncomingFile,
  IncomingFileState,
  IncomingFinding,
  IncomingListPage,
  IncomingListQuery,
  IncomingListRow,
  IncomingRecord,
  IncomingValidation,
  NewIncoming,
  NewIncomingValidation,
  RecordedMatch,
  SellerHistory,
} from './incoming.js';

export {
  finishTour,
  markOnboarding,
  onboardingState,
  tourDone,
  tourExamples,
} from './onboarding.js';
export type { OnboardingState, TourExamples } from './onboarding.js';
export { opsMetrics, queueHealth } from './ops.js';
export type { OpsMetrics, QueueHealth } from './ops.js';

export { APP_ROLE, MIGRATOR_ROLE, WORKER_ROLE } from './roles.js';

export {
  createCustomer,
  CUSTOMER_PAGE_SIZE,
  findCustomerMatch,
  getCustomer,
  InvalidCustomerError,
  listCustomers,
  setCustomerArchived,
  updateCustomer,
} from './customers.js';
export type { CustomerListPage, CustomerListQuery, CustomerRecord } from './customers.js';
