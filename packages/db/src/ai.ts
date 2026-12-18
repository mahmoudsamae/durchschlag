import { type ExtractionResult, ExtractionResultSchema } from '@durchschlag/core';

import { type Tx, UUID } from './db.js';

// AI calls and budgets (ADR-0015, migration 0007). All of it runs inside `withJob` of an `extract` job: the budget
// functions need a held lease, and the call table is bound to the job's document.
//
// The three steps around a model call are three SHORT transactions, never one: `reserveAi` (and `findAiCall` before it),
// then the model call WITHOUT a transaction, then `insertAiCall` + `settleAi` together. A transaction open during a call
// would hold a connection and a row lock for seconds.

export interface AiCallInput {
  readonly documentId: string;
  readonly tier: 'ai_small' | 'ai_large';
  readonly provider: string;
  readonly model: string;
  readonly promptVersion: string;
  readonly promptHash: string;
  readonly inputHash: string;
  readonly redactions: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheWriteTokens: number;
  readonly cacheReadTokens: number;
  readonly costMicros: number;
  readonly latencyMs: number;
  readonly outcome: 'accepted' | 'rejected' | 'failed';
  /** A rejection code or a provider failure code; null when accepted. */
  readonly code: string | null;
  /** The validated, checked answer when accepted; null otherwise. */
  readonly result: ExtractionResult | null;
  /** The provider was a recording: hand-made, tests the pipeline, not a model. */
  readonly synthetic: boolean;
}

export interface AiCallRecord extends AiCallInput {
  readonly id: string;
  readonly createdAt: Date;
}

const SHA = /^[0-9a-f]{64}$/;
const CODE = /^[a-z][a-z0-9_]{0,29}$/;

function checkId(id: string, what: string): void {
  if (!UUID.test(id)) throw new TypeError(`${what} must be a UUID`);
}

function nonNegative(n: number, what: string): number {
  if (!Number.isSafeInteger(n) || n < 0)
    throw new TypeError(`${what} must be a non-negative integer`);
  return n;
}

/** Appends one call. The result is validated with the strict schema on the way in. */
export async function insertAiCall(tx: Tx, input: AiCallInput): Promise<string> {
  checkId(input.documentId, 'document id');
  if (!SHA.test(input.promptHash) || !SHA.test(input.inputHash))
    throw new TypeError('prompt and input hashes must be sha256 hex');
  if (input.code !== null && !CODE.test(input.code))
    throw new TypeError('code must be a short code');
  if ((input.outcome === 'accepted') !== (input.result !== null))
    throw new TypeError('exactly an accepted call has a result');
  const result = input.result === null ? null : ExtractionResultSchema.parse(input.result);
  const r = await tx.query<{ id: string }>(
    `INSERT INTO ai_calls (tenant_id, document_id, tier, provider, model, prompt_version, prompt_hash, input_hash,
                           redactions, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens,
                           cost_micros, latency_ms, outcome, code, result, synthetic)
     VALUES (app.current_tenant_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
     RETURNING id`,
    [
      input.documentId,
      input.tier,
      input.provider,
      input.model,
      input.promptVersion,
      input.promptHash,
      input.inputHash,
      nonNegative(input.redactions, 'redactions'),
      nonNegative(input.inputTokens, 'input tokens'),
      nonNegative(input.outputTokens, 'output tokens'),
      nonNegative(input.cacheWriteTokens, 'cache write tokens'),
      nonNegative(input.cacheReadTokens, 'cache read tokens'),
      nonNegative(input.costMicros, 'cost'),
      nonNegative(Math.round(input.latencyMs), 'latency'),
      input.outcome,
      input.code,
      result,
      input.synthetic,
    ],
  );
  const row = r.rows[0];
  if (!row) throw new Error('insertAiCall: no row returned');
  return row.id;
}

interface Row {
  id: string;
  document_id: string;
  tier: 'ai_small' | 'ai_large';
  provider: string;
  model: string;
  prompt_version: string;
  prompt_hash: string;
  input_hash: string;
  redactions: number;
  input_tokens: number;
  output_tokens: number;
  cache_write_tokens: number;
  cache_read_tokens: number;
  cost_micros: string;
  latency_ms: number;
  outcome: 'accepted' | 'rejected' | 'failed';
  code: string | null;
  result: unknown;
  synthetic: boolean;
  created_at: Date;
}

const toRecord = (row: Row): AiCallRecord => ({
  id: row.id,
  documentId: row.document_id,
  tier: row.tier,
  provider: row.provider,
  model: row.model,
  promptVersion: row.prompt_version,
  promptHash: row.prompt_hash,
  inputHash: row.input_hash,
  redactions: row.redactions,
  inputTokens: row.input_tokens,
  outputTokens: row.output_tokens,
  cacheWriteTokens: row.cache_write_tokens,
  cacheReadTokens: row.cache_read_tokens,
  // bigint comes back as a string; costs stay far below 2^53.
  costMicros: Number(row.cost_micros),
  latencyMs: row.latency_ms,
  outcome: row.outcome,
  code: row.code,
  // A stored result is validated again on the way out: a row is not trusted just because it is in the database.
  result: row.result === null ? null : ExtractionResultSchema.parse(row.result),
  synthetic: row.synthetic,
  createdAt: row.created_at,
});

/**
 * The newest call of this document that gave an answer (accepted or rejected) for exactly this input, model and prompt,
 * or null. A failed call is not an answer and is tried again. This is what makes a retry after a crash free.
 */
export async function findAiCall(
  tx: Tx,
  documentId: string,
  key: { readonly inputHash: string; readonly model: string; readonly promptHash: string },
): Promise<AiCallRecord | null> {
  checkId(documentId, 'document id');
  const r = await tx.query<Row>(
    `SELECT id, document_id, tier, provider, model, prompt_version, prompt_hash, input_hash, redactions, input_tokens,
            output_tokens, cache_write_tokens, cache_read_tokens, cost_micros::text, latency_ms, outcome, code, result,
            synthetic, created_at
       FROM ai_calls
      WHERE document_id = $1 AND input_hash = $2 AND model = $3 AND prompt_hash = $4
        AND outcome IN ('accepted', 'rejected')
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [documentId, key.inputHash, key.model, key.promptHash],
  );
  const row = r.rows[0];
  return row ? toRecord(row) : null;
}

/** Every call of a document, oldest first (the eval, the audit view). */
export async function listAiCalls(tx: Tx, documentId: string): Promise<AiCallRecord[]> {
  checkId(documentId, 'document id');
  const r = await tx.query<Row>(
    `SELECT id, document_id, tier, provider, model, prompt_version, prompt_hash, input_hash, redactions, input_tokens,
            output_tokens, cache_write_tokens, cache_read_tokens, cost_micros::text, latency_ms, outcome, code, result,
            synthetic, created_at
       FROM ai_calls WHERE document_id = $1 ORDER BY created_at, id`,
    [documentId],
  );
  return r.rows.map(toRecord);
}

/**
 * Sets `micros` aside against the global day cap and the tenant's month cap in one atomic step (app.reserve_ai), or
 * returns null when a cap would be exceeded: the document then goes to a person, it is not an error.
 */
export async function reserveAi(
  tx: Tx,
  input: {
    readonly micros: number;
    readonly tenantMonthCapMicros: number;
    readonly globalDayCapMicros: number;
  },
): Promise<string | null> {
  const r = await tx.query<{ id: string | null }>('SELECT app.reserve_ai($1, $2, $3) AS id', [
    nonNegative(input.micros, 'micros'),
    nonNegative(input.tenantMonthCapMicros, 'tenant month cap'),
    nonNegative(input.globalDayCapMicros, 'global day cap'),
  ]);
  return r.rows[0]?.id ?? null;
}

/** Turns a reservation into the real cost. Exactly once: false when it was settled already. */
export async function settleAi(
  tx: Tx,
  reservationId: string,
  actualMicros: number,
): Promise<boolean> {
  checkId(reservationId, 'reservation id');
  const r = await tx.query<{ settled: boolean }>('SELECT app.settle_ai($1, $2) AS settled', [
    reservationId,
    nonNegative(actualMicros, 'actual micros'),
  ]);
  return r.rows[0]?.settled === true;
}

export interface MonthUsage {
  readonly reservedMicros: number;
  readonly spentMicros: number;
}

/** What the current tenant has reserved and spent this UTC month (app role, for a usage display). */
export async function monthUsage(tx: Tx): Promise<MonthUsage> {
  const r = await tx.query<{ reserved_micros: string; spent_micros: string }>(
    `SELECT reserved_micros::text, spent_micros::text FROM ai_budget_month
      WHERE month = pg_catalog.date_trunc('month', pg_catalog.now() AT TIME ZONE 'UTC')::date`,
  );
  const row = r.rows[0];
  return {
    reservedMicros: Number(row?.reserved_micros ?? 0),
    spentMicros: Number(row?.spent_micros ?? 0),
  };
}
