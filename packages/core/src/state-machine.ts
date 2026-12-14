import { err, ok, type Result } from './result.js';

// Invoice life cycle, as in docs/architecture.md; the ambiguous points are decided in ADR-0007.
//
//   uploaded -> extracting -> extracted -> in_review -> reviewed -> validated -> finalized -> sent
//   extracting -> failed (retryable)       reviewed -> failed (validation infrastructure error, retryable)
//   reviewed -> validation_failed -> in_review
//   finalized | sent -> cancelled          (only through a new cancellation document, never by editing)

export const INVOICE_STATES = [
  'uploaded',
  'extracting',
  'extracted',
  'in_review',
  'reviewed',
  'validated',
  'finalized',
  'sent',
  'failed',
  'validation_failed',
  'cancelled',
] as const;
export type InvoiceState = (typeof INVOICE_STATES)[number];

/** Events without a payload. */
export const SIMPLE_EVENT_TYPES = [
  'start_extraction',
  'extraction_succeeded',
  'extraction_failed',
  'start_review',
  'approve',
  'validation_passed',
  'validation_rejected',
  'validation_errored',
  'return_to_review',
  'retry_extraction',
  'retry_validation',
  'finalize',
  'mark_sent',
] as const;
export type SimpleEventType = (typeof SIMPLE_EVENT_TYPES)[number];

export const INVOICE_EVENT_TYPES = [...SIMPLE_EVENT_TYPES, 'cancel'] as const;
export type InvoiceEventType = (typeof INVOICE_EVENT_TYPES)[number];

/** `cancel` carries the id of the cancellation document (Stornorechnung / credit note 381) that justifies it. */
export type InvoiceEvent =
  | { readonly type: SimpleEventType }
  | { readonly type: 'cancel'; readonly cancellationDocumentId: string };

export interface Transition {
  readonly from: InvoiceState;
  readonly event: InvoiceEventType;
  readonly to: InvoiceState;
}

export const TRANSITIONS: readonly Transition[] = [
  { from: 'uploaded', event: 'start_extraction', to: 'extracting' },
  { from: 'extracting', event: 'extraction_succeeded', to: 'extracted' },
  { from: 'extracting', event: 'extraction_failed', to: 'failed' },
  { from: 'extracted', event: 'start_review', to: 'in_review' },
  { from: 'in_review', event: 'approve', to: 'reviewed' },
  { from: 'reviewed', event: 'validation_passed', to: 'validated' },
  { from: 'reviewed', event: 'validation_rejected', to: 'validation_failed' },
  { from: 'reviewed', event: 'validation_errored', to: 'failed' },
  { from: 'validation_failed', event: 'return_to_review', to: 'in_review' },
  // `failed` has two origins. The caller (the database function, prompt 04) must store the origin and send the
  // matching retry event; this pure function cannot tell them apart. See ADR-0007.
  { from: 'failed', event: 'retry_extraction', to: 'extracting' },
  { from: 'failed', event: 'retry_validation', to: 'reviewed' },
  { from: 'validated', event: 'finalize', to: 'finalized' },
  { from: 'finalized', event: 'mark_sent', to: 'sent' },
  { from: 'finalized', event: 'cancel', to: 'cancelled' },
  { from: 'sent', event: 'cancel', to: 'cancelled' },
];

export type TransitionError =
  | {
      readonly code: 'ILLEGAL_TRANSITION';
      readonly from: InvoiceState;
      readonly event: InvoiceEventType;
    }
  | {
      readonly code: 'MISSING_CANCELLATION_DOCUMENT';
      readonly from: InvoiceState;
      readonly event: 'cancel';
    };

/** Pure transition function. Illegal transitions are values, not exceptions. */
export function transition(
  state: InvoiceState,
  event: InvoiceEvent,
): Result<InvoiceState, TransitionError> {
  const match = TRANSITIONS.find((t) => t.from === state && t.event === event.type);
  if (!match) return err({ code: 'ILLEGAL_TRANSITION', from: state, event: event.type });
  if (event.type === 'cancel' && event.cancellationDocumentId.trim() === '') {
    return err({ code: 'MISSING_CANCELLATION_DOCUMENT', from: state, event: 'cancel' });
  }
  return ok(match.to);
}

export const allowedEvents = (state: InvoiceState): InvoiceEventType[] =>
  TRANSITIONS.filter((t) => t.from === state).map((t) => t.event);

/** No event can leave this state. */
export const isTerminal = (state: InvoiceState): boolean => allowedEvents(state).length === 0;

/** From `finalized` on, the invoice rows are read-only (database trigger, docs/architecture.md). */
export const isImmutable = (state: InvoiceState): boolean =>
  state === 'finalized' || state === 'sent' || state === 'cancelled';
