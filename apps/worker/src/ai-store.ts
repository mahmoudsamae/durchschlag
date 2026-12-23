import type { AiStore, CallKey, CallRecord, Reservation, StoredCall } from '@durchschlag/ai';
import { effectivePlan } from '@durchschlag/core';
import {
  findAiCall,
  getSubscription,
  insertAiCall,
  recordAiLimit,
  reserveAi,
  settleAi,
  type Tx,
} from '@durchschlag/db';

// The AI store on PostgreSQL (ADR-0015, migration 0007). Every method is ONE short transaction inside `withJob`, and the
// model call itself happens between two of them, never inside one:
//   find     before the call: an answer of an earlier attempt, so a retry never pays twice;
//   reserve  before the call: the cost estimate, set aside against both caps in one atomic statement;
//   record   after the call: the call row (with the validated result) AND the settlement, together, BEFORE the answer is
//            used. A crash after this point loses nothing: the retry finds the row.

export interface DbAiStoreOptions {
  readonly withJob: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  /** The document named in the job: the only one this store reads and writes. */
  readonly documentId: string;
  /** The operator's cap. The plan of the company can only lower it (ADR-0019). */
  readonly tenantMonthCapMicros: number;
  readonly globalDayCapMicros: number;
  /** Runs right after a call was stored. A test hook that stands in for a crash between the call and its use. */
  readonly afterRecord?: (call: CallRecord) => void | Promise<void>;
}

export function createDbAiStore(options: DbAiStoreOptions): AiStore {
  const { withJob, documentId } = options;
  return {
    async find(key: CallKey): Promise<StoredCall | null> {
      const found = await withJob((tx) => findAiCall(tx, documentId, key));
      if (!found) return null;
      return {
        tier: found.tier,
        provider: found.provider,
        model: found.model,
        promptVersion: found.promptVersion,
        promptHash: found.promptHash,
        inputHash: found.inputHash,
        redactions: found.redactions,
        latencyMs: found.latencyMs,
        usage: {
          inputTokens: found.inputTokens,
          outputTokens: found.outputTokens,
          cacheWriteTokens: found.cacheWriteTokens,
          cacheReadTokens: found.cacheReadTokens,
        },
        outcome: found.outcome,
        code: found.code as StoredCall['code'],
        costMicros: found.costMicros,
        result: found.result,
      };
    },

    async reserve(micros: number): Promise<Reservation | null> {
      const id = await withJob(async (tx) => {
        const plan = effectivePlan(await getSubscription(tx), new Date());
        const reserved = await reserveAi(tx, {
          micros,
          tenantMonthCapMicros: Math.min(options.tenantMonthCapMicros, plan.aiBudgetMicros),
          globalDayCapMicros: options.globalDayCapMicros,
        });
        // Only when the budget of the plan is the reason (not a cap of the operator): then a bigger plan would help.
        if (reserved === null)
          await recordAiLimit(tx, {
            micros,
            tenantMonthCapMicros: plan.aiBudgetMicros,
            plan: plan.id,
          });
        return reserved;
      });
      return id === null ? null : { id, micros };
    },

    async record(call: CallRecord, reservation: Reservation | null): Promise<void> {
      await withJob(async (tx) => {
        await insertAiCall(tx, {
          documentId,
          tier: call.tier,
          provider: call.provider,
          model: call.model,
          promptVersion: call.promptVersion,
          promptHash: call.promptHash,
          inputHash: call.inputHash,
          redactions: call.redactions,
          inputTokens: call.usage.inputTokens,
          outputTokens: call.usage.outputTokens,
          cacheWriteTokens: call.usage.cacheWriteTokens,
          cacheReadTokens: call.usage.cacheReadTokens,
          costMicros: call.costMicros,
          latencyMs: call.latencyMs,
          outcome: call.outcome,
          code: call.code,
          result: call.result,
          synthetic: call.provider === 'recorded',
        });
        if (reservation) await settleAi(tx, reservation.id, call.costMicros);
      });
      await options.afterRecord?.(call);
    },
  };
}
