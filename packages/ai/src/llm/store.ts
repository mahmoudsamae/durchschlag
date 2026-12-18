import type { ExtractionResult } from '@durchschlag/core';

import type { CallOutcome, ProviderFailure, RejectionCode, Usage } from './types.js';

// The port between the AI tiers and storage (ADR-0015). The worker implements it on PostgreSQL in short transactions
// (reserve; record + settle) and never holds one open while a model works. Tests and the eval use the in-memory
// implementation below, which has the same semantics.

export interface CallKey {
  /** sha256 of the redacted document text. */
  readonly inputHash: string;
  readonly model: string;
  /** sha256 of the prompt file: another prompt is another call, even under the same version name. */
  readonly promptHash: string;
}

/** One model call as stored in `ai_calls` (append-only). No document text, no prompt, no raw answer. */
export interface CallRecord extends CallKey {
  readonly tier: 'ai_small' | 'ai_large';
  /** `anthropic`, `recorded`. A recorded call is synthetic. */
  readonly provider: string;
  readonly promptVersion: string;
  readonly redactions: number;
  readonly latencyMs: number;
  readonly usage: Usage;
  readonly outcome: CallOutcome;
  /** RejectionCode when rejected, ProviderFailure when failed, null when accepted. */
  readonly code: RejectionCode | ProviderFailure | null;
  /** Micro-euros, rounded up, from the reported usage. */
  readonly costMicros: number;
  /** The validated, checked answer when accepted; null otherwise. */
  readonly result: ExtractionResult | null;
}

export type StoredCall = CallRecord;

export interface Reservation {
  readonly id: string;
  /** What was reserved, in micro-euros. */
  readonly micros: number;
}

export interface AiStore {
  /**
   * An earlier call with this key that gave an answer (accepted or rejected), or null. A failed call is not an answer:
   * it is tried again.
   */
  find(key: CallKey): Promise<StoredCall | null>;
  /**
   * Reserves `micros` against the tenant's monthly budget and the global daily cap in ONE atomic step, or returns null
   * when either would be exceeded. No check-then-act.
   */
  reserve(micros: number): Promise<Reservation | null>;
  /** Appends the call and settles the reservation (reserved becomes the real cost) in one short transaction. */
  record(call: CallRecord, reservation: Reservation | null): Promise<void>;
}

/** The same semantics in memory, for tests and the eval. Not for production. */
export class MemoryAiStore implements AiStore {
  readonly calls: CallRecord[] = [];
  reserved = 0;
  spent = 0;
  private next = 1;
  private readonly open = new Map<string, number>();

  constructor(readonly capMicros: number = Number.MAX_SAFE_INTEGER) {}

  find(key: CallKey): Promise<StoredCall | null> {
    const found = [...this.calls]
      .reverse()
      .find(
        (c) =>
          c.inputHash === key.inputHash &&
          c.model === key.model &&
          c.promptHash === key.promptHash &&
          (c.outcome === 'accepted' || c.outcome === 'rejected'),
      );
    return Promise.resolve(found ?? null);
  }

  reserve(micros: number): Promise<Reservation | null> {
    if (this.reserved + this.spent + micros > this.capMicros) return Promise.resolve(null);
    this.reserved += micros;
    const id = String(this.next++);
    this.open.set(id, micros);
    return Promise.resolve({ id, micros });
  }

  record(call: CallRecord, reservation: Reservation | null): Promise<void> {
    this.calls.push(call);
    if (reservation && this.open.delete(reservation.id)) {
      this.reserved -= reservation.micros;
      this.spent += call.costMicros;
    }
    return Promise.resolve();
  }
}
