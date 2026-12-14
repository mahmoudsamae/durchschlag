import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  allowedEvents,
  INVOICE_EVENT_TYPES,
  INVOICE_STATES,
  type InvoiceEvent,
  type InvoiceEventType,
  type InvoiceState,
  isImmutable,
  isTerminal,
  TRANSITIONS,
  transition,
} from './state-machine.js';

const event = (type: InvoiceEventType): InvoiceEvent =>
  type === 'cancel' ? { type, cancellationDocumentId: 'CN-1' } : { type };

/** The transition table of docs/architecture.md, as agreed in ADR-0007. */
const EXPECTED: ReadonlyArray<readonly [InvoiceState, InvoiceEventType, InvoiceState]> = [
  ['uploaded', 'start_extraction', 'extracting'],
  ['extracting', 'extraction_succeeded', 'extracted'],
  ['extracting', 'extraction_failed', 'failed'],
  ['extracted', 'start_review', 'in_review'],
  ['in_review', 'approve', 'reviewed'],
  ['reviewed', 'validation_passed', 'validated'],
  ['reviewed', 'validation_rejected', 'validation_failed'],
  ['reviewed', 'validation_errored', 'failed'],
  ['validation_failed', 'return_to_review', 'in_review'],
  ['failed', 'retry_extraction', 'extracting'],
  ['failed', 'retry_validation', 'reviewed'],
  ['validated', 'finalize', 'finalized'],
  ['finalized', 'mark_sent', 'sent'],
  ['finalized', 'cancel', 'cancelled'],
  ['sent', 'cancel', 'cancelled'],
];

describe('transition table', () => {
  it('matches the agreed table exactly', () => {
    const actual = TRANSITIONS.map((t) => [t.from, t.event, t.to]);
    expect(actual).toEqual(EXPECTED.map((e) => [...e]));
  });

  it('has the eleven states of the architecture document', () => {
    expect([...INVOICE_STATES].sort()).toEqual(
      [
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
      ].sort(),
    );
  });
});

describe('transition(state, event)', () => {
  it.each(EXPECTED)('%s --%s--> %s', (from, type, to) => {
    expect(transition(from, event(type))).toEqual({ ok: true, value: to });
  });

  it('decides every one of the state x event pairs, never throwing', () => {
    for (const state of INVOICE_STATES) {
      for (const type of INVOICE_EVENT_TYPES) {
        const allowed = EXPECTED.some(([f, e]) => f === state && e === type);
        const result = transition(state, event(type));
        expect(result.ok, `${state} + ${type}`).toBe(allowed);
        if (!result.ok) {
          expect(result.error).toEqual({ code: 'ILLEGAL_TRANSITION', from: state, event: type });
        }
      }
    }
  });

  it('walks the whole happy path from upload to sent', () => {
    const path: InvoiceEventType[] = [
      'start_extraction',
      'extraction_succeeded',
      'start_review',
      'approve',
      'validation_passed',
      'finalize',
      'mark_sent',
    ];
    let state: InvoiceState = 'uploaded';
    for (const type of path) {
      const r = transition(state, event(type));
      expect(r.ok).toBe(true);
      if (r.ok) state = r.value;
    }
    expect(state).toBe('sent');
  });

  it('sends a rejected validation back to review', () => {
    expect(transition('reviewed', event('validation_rejected'))).toEqual({
      ok: true,
      value: 'validation_failed',
    });
    expect(transition('validation_failed', event('return_to_review'))).toEqual({
      ok: true,
      value: 'in_review',
    });
  });

  it('never leaves finalized by editing: only sending or cancelling', () => {
    expect(allowedEvents('finalized').sort()).toEqual(['cancel', 'mark_sent']);
    expect(transition('finalized', event('start_review')).ok).toBe(false);
    expect(transition('finalized', event('approve')).ok).toBe(false);
    expect(transition('validated', event('start_review')).ok).toBe(false);
  });
});

describe('cancellation needs a cancellation document', () => {
  it.each(['finalized', 'sent'] as const)('refuses to cancel %s without a document id', (from) => {
    const r = transition(from, { type: 'cancel', cancellationDocumentId: '' });
    expect(r).toEqual({
      ok: false,
      error: { code: 'MISSING_CANCELLATION_DOCUMENT', from, event: 'cancel' },
    });
    const blank = transition(from, { type: 'cancel', cancellationDocumentId: '   ' });
    expect(blank.ok).toBe(false);
  });

  it('cancels with a document id', () => {
    expect(transition('finalized', { type: 'cancel', cancellationDocumentId: 'CN-7' })).toEqual({
      ok: true,
      value: 'cancelled',
    });
    expect(transition('sent', { type: 'cancel', cancellationDocumentId: 'CN-7' })).toEqual({
      ok: true,
      value: 'cancelled',
    });
  });

  it('reports an illegal transition, not a missing document, when the state does not allow cancelling', () => {
    const r = transition('in_review', { type: 'cancel', cancellationDocumentId: '' });
    expect(r).toEqual({
      ok: false,
      error: { code: 'ILLEGAL_TRANSITION', from: 'in_review', event: 'cancel' },
    });
  });

  it('cancelled is terminal', () => {
    expect(isTerminal('cancelled')).toBe(true);
    expect(allowedEvents('cancelled')).toEqual([]);
    for (const type of INVOICE_EVENT_TYPES) {
      expect(transition('cancelled', event(type)).ok).toBe(false);
    }
  });
});

describe('helpers', () => {
  it('marks finalized, sent and cancelled as immutable (read-only rows)', () => {
    expect(INVOICE_STATES.filter(isImmutable).sort()).toEqual(['cancelled', 'finalized', 'sent']);
  });

  it('only cancelled is terminal', () => {
    expect(INVOICE_STATES.filter(isTerminal)).toEqual(['cancelled']);
  });

  it('reaches every state from uploaded', () => {
    const seen = new Set<InvoiceState>(['uploaded']);
    let grew = true;
    while (grew) {
      grew = false;
      for (const t of TRANSITIONS) {
        if (seen.has(t.from) && !seen.has(t.to)) {
          seen.add(t.to);
          grew = true;
        }
      }
    }
    expect([...seen].sort()).toEqual([...INVOICE_STATES].sort());
  });

  it('random event sequences only ever visit known states and follow the table', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...INVOICE_EVENT_TYPES), { maxLength: 40 }), (types) => {
        let state: InvoiceState = 'uploaded';
        for (const type of types) {
          const r = transition(state, event(type));
          if (r.ok) {
            expect(
              TRANSITIONS.some((t) => t.from === state && t.event === type && t.to === r.value),
            ).toBe(true);
            state = r.value;
          }
          expect(INVOICE_STATES).toContain(state);
        }
      }),
    );
  });
});
