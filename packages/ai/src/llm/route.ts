import type {
  ExtractionErrorCode,
  ExtractionProvenance,
  ExtractionResult,
  ExtractionTier,
  FieldProvenance,
  TextModel,
} from '@durchschlag/core';

import type { DeterministicExtraction } from '../extract.js';
import { REVIEW_THRESHOLD } from '../rules/confidence.js';
import { visibleOnly } from '../visible.js';
import { checkAnswer } from './checks.js';
import { costMicros, estimateMicros } from './cost.js';
import { mergeAnswer } from './merge.js';
import { buildModelInput, type ModelInput, type PromptSpec, serializeForModel } from './prompt.js';
import { DISABLED_ID } from './providers.js';
import type { AiStore, CallRecord, StoredCall } from './store.js';
import {
  type CallOutcome,
  type ExtractionProvider,
  NO_USAGE,
  type ProviderFailure,
  type ProviderOutcome,
  type RejectionCode,
  type Usage,
} from './types.js';
import { validateAnswer } from './validate.js';

// Tiers 2 and 3 (ADR-0004, ADR-0015). Pure orchestration over ports: the providers, the store (budget and call table)
// and the clock are injected, so the same code runs against the live provider, a recording, or an in-memory store.
//
//   needsAi?  The model runs only when the deterministic result fails its own checks: a required field is missing or
//             low-confidence, or the lines do not reconcile with the printed totals. Otherwise there is NO call.
//   Tier 2    the small model. Its answer must parse, pass the strict schema and the deterministic checks, else it is
//             rejected as a whole (never partly used).
//   Tier 3    the larger model, only if the result is still incomplete after Tier 2, at most once per document.
//   Tier 4    whatever is left goes to a person: an unavailable provider, an exhausted budget and a rejected answer
//             are not errors for the user, only a code stored next to the extraction.

export interface AiDeps {
  readonly small: ExtractionProvider;
  readonly large: ExtractionProvider;
  readonly prompt: PromptSpec;
  readonly store: AiStore;
  /** Characters of redacted document text; more goes to a person, never cut. */
  readonly maxInputChars: number;
  /** Hard cap on generated tokens per call. */
  readonly maxOutputTokens: number;
  readonly today: Date;
  readonly signal?: AbortSignal;
}

// --- What is still missing -----------------------------------------------------------------------------------------

export interface Gaps {
  readonly missing: readonly string[];
  readonly low: readonly string[];
  readonly mismatch: boolean;
}

/**
 * What a result still lacks. Required: the issue date, the buyer's name, and at least one line with name, quantity,
 * unit price and VAT rate. A value below the review threshold counts as low, unless a model already supplied it or
 * flagged it: asking a model again about its own answer would loop.
 */
export function gapsOf(result: ExtractionResult, fields: Readonly<Record<string, FieldProvenance>>): Gaps {
  const missing: string[] = [];
  const low: string[] = [];
  const check = (path: string, f: { confidence: number } | undefined) => {
    if (!f) {
      missing.push(path);
      return;
    }
    const prov = fields[path];
    if (f.confidence < REVIEW_THRESHOLD && prov?.source !== 'ai' && !prov?.reasons.includes('ai_disagrees'))
      low.push(path);
  };
  check('issueDate', result.issueDate);
  check('buyer.name', result.buyer?.name);
  if (result.lines.length === 0) missing.push('lines');
  result.lines.forEach((line, i) => {
    for (const key of ['name', 'quantity', 'unitPrice', 'vatRate'] as const)
      check(`lines[${String(i)}].${key}`, line[key]);
  });
  const mismatch = Object.values(fields).some((f) => f.reasons.includes('totals_mismatch'));
  return { missing, low, mismatch };
}

export const needsAi = (g: Gaps): boolean => g.missing.length > 0 || g.low.length > 0 || g.mismatch;

// --- One call -------------------------------------------------------------------------------------------------------

export interface CallSummary {
  readonly tier: 'ai_small' | 'ai_large';
  readonly provider: string;
  readonly model: string;
  readonly outcome: CallOutcome;
  /** RejectionCode or ProviderFailure; null when accepted. */
  readonly code: RejectionCode | ProviderFailure | null;
  readonly usage: Usage;
  readonly costMicros: number;
  readonly latencyMs: number;
  readonly redactions: number;
  /** The answer came from a stored call of an earlier attempt: nothing was paid again. */
  readonly reused: boolean;
}

type TierResult =
  | { readonly kind: 'answer'; readonly result: ExtractionResult; readonly call: CallSummary }
  | { readonly kind: 'rejected'; readonly call: CallSummary }
  | { readonly kind: 'failed'; readonly call: CallSummary }
  | { readonly kind: 'budget' };

const summaryOf = (call: CallRecord | StoredCall, reused: boolean): CallSummary => ({
  tier: call.tier,
  provider: call.provider,
  model: call.model,
  outcome: call.outcome,
  code: call.code,
  usage: call.usage,
  costMicros: call.costMicros,
  latencyMs: call.latencyMs,
  redactions: call.redactions,
  reused,
});

async function callTier(
  tier: 'ai_small' | 'ai_large',
  provider: ExtractionProvider,
  input: ModelInput,
  printed: ExtractionProvenance['printed'],
  deps: AiDeps,
): Promise<TierResult> {
  const key = { inputHash: input.inputHash, model: provider.model, promptHash: deps.prompt.hash };

  // A retry after a crash finds the earlier answer and does not pay for it again.
  const stored = await deps.store.find(key);
  if (stored?.outcome === 'accepted' && stored.result) {
    return { kind: 'answer', result: stored.result, call: summaryOf(stored, true) };
  }
  if (stored?.outcome === 'rejected') return { kind: 'rejected', call: summaryOf(stored, true) };

  const estimate = estimateMicros(
    provider.model,
    deps.prompt.text.length + input.document.length,
    deps.maxOutputTokens,
  );
  const reservation = await deps.store.reserve(estimate);
  if (!reservation) return { kind: 'budget' };

  // No transaction and no lock is held while the model works.
  let outcome: ProviderOutcome;
  try {
    outcome = await provider.extract(
      { promptVersion: deps.prompt.version, system: deps.prompt.text, document: input.document },
      { maxTokens: deps.maxOutputTokens, ...(deps.signal ? { signal: deps.signal } : {}) },
    );
  } catch (error) {
    // A missing recording is a test bug and must surface; anything else is "the provider gave no answer".
    if (error instanceof Error && error.name === 'RecordedMissingError') throw error;
    outcome = { ok: false, code: 'network', usage: NO_USAGE, latencyMs: 0 };
  }

  const base = {
    tier,
    provider: provider.id,
    model: provider.model,
    promptVersion: deps.prompt.version,
    promptHash: deps.prompt.hash,
    inputHash: input.inputHash,
    redactions: input.redactions,
    latencyMs: outcome.latencyMs,
    usage: outcome.usage,
  };

  if (!outcome.ok) {
    // A timeout may still have been billed: count the whole reservation. Other failures cost nothing.
    const cost = outcome.code === 'timeout' ? estimate : costMicros(provider.model, outcome.usage);
    const call: CallRecord = {
      ...base,
      outcome: 'failed',
      code: outcome.code,
      costMicros: cost,
      result: null,
    };
    await deps.store.record(call, reservation);
    return { kind: 'failed', call: summaryOf(call, false) };
  }

  const cost = costMicros(provider.model, outcome.usage);
  const validated = validateAnswer(outcome.raw);
  let rejection: RejectionCode | null = validated.ok ? null : validated.code;
  if (validated.ok && checkAnswer(validated.result, printed, deps.today).length > 0)
    rejection = 'checks_failed';

  // Stored BEFORE it is used: from here on a crash cannot make us pay for this answer again.
  const call: CallRecord =
    validated.ok && rejection === null
      ? { ...base, outcome: 'accepted', code: null, costMicros: cost, result: validated.result }
      : { ...base, outcome: 'rejected', code: rejection, costMicros: cost, result: null };
  await deps.store.record(call, reservation);
  return call.outcome === 'accepted' && call.result
    ? { kind: 'answer', result: call.result, call: summaryOf(call, false) }
    : { kind: 'rejected', call: summaryOf(call, false) };
}

// --- The tiers ------------------------------------------------------------------------------------------------------

export interface AiRun {
  readonly result: ExtractionResult;
  readonly provenance: ExtractionProvenance;
  /** Every call made or reused, in order. Empty when no model was needed or available. */
  readonly calls: readonly CallSummary[];
  /** The larger model was asked after the small one. */
  readonly escalated: boolean;
  /** Values of the result that come from a model. */
  readonly aiFields: number;
}

const skipped = (det: DeterministicExtraction, code: ExtractionErrorCode | null): AiRun => ({
  result: det.result,
  provenance: { ...det.provenance, code: det.provenance.code ?? code },
  calls: [],
  escalated: false,
  aiFields: 0,
});

/** Whether the AI tiers can run at all: a real small provider, not the disabled one. */
export const aiAvailable = (deps: Pick<AiDeps, 'small'>): boolean => deps.small.id !== DISABLED_ID;

export async function runAiTiers(
  det: DeterministicExtraction,
  model: TextModel,
  deps: AiDeps,
): Promise<AiRun> {
  const detGaps = gapsOf(det.result, det.provenance.fields);
  // Nothing to ask: complete and confident. Not a skip with a code, simply no model call (ADR-0004).
  if (!needsAi(detGaps)) return skipped(det, null);
  // A document that could not be read has no text to send (no text layer, over a limit).
  if (det.provenance.code !== null) return skipped(det, null);
  if (!aiAvailable(deps)) return skipped(det, 'ai_unavailable');

  // Hidden text is not sent (ADR-0015): the same visible text the rules read. No visible text, nothing to send.
  const visible = visibleOnly(model).model;
  if (serializeForModel(visible).trim() === '') return skipped(det, null);
  const input = buildModelInput(visible, deps.maxInputChars);
  if (!input) return skipped(det, 'ai_input_too_large');

  const calls: CallSummary[] = [];
  let result = det.result;
  let fields: Record<string, FieldProvenance> = { ...det.provenance.fields };
  let aiTier: 'ai_small' | 'ai_large' | null = null;
  let aiFields = 0;
  let code: ExtractionErrorCode | null = null;
  let escalated = false;

  const tiers = [
    { tier: 'ai_small', provider: deps.small },
    { tier: 'ai_large', provider: deps.large },
  ] as const;

  for (const { tier, provider } of tiers) {
    if (tier === 'ai_large') {
      // At most one escalation, and only for a result that is still incomplete.
      if (!needsAi(gapsOf(result, fields))) break;
      if (provider.id === DISABLED_ID) break;
      escalated = true;
    }
    const step = await callTier(tier, provider, input, det.provenance.printed, deps);
    if (step.kind === 'budget') {
      code = 'ai_budget_exhausted';
      break;
    }
    calls.push(step.call);
    if (step.kind === 'answer') {
      const merged = mergeAnswer(result, fields, step.result, {
        model: provider.model,
        promptVersion: deps.prompt.version,
      });
      result = merged.result;
      fields = merged.fields;
      aiFields += merged.aiFields;
      if (merged.aiFields > 0) aiTier = tier;
      continue;
    }
    if (step.kind === 'rejected') {
      code = 'ai_rejected';
      continue;
    }
    // The provider gave no answer. A refusal or a truncated answer may still go better with the larger model; an
    // outage, a timeout or a client error will not.
    code = 'ai_unavailable';
    if (step.call.code !== 'refusal' && step.call.code !== 'max_tokens') break;
  }

  const tier: ExtractionTier = aiTier ?? det.provenance.tier;
  return {
    result,
    // A code only when the model did not help; a rejection that a later tier made up for is in the call table.
    provenance: {
      ...det.provenance,
      tier,
      fields,
      code: aiFields > 0 ? det.provenance.code : (det.provenance.code ?? code),
    },
    calls,
    escalated,
    aiFields,
  };
}
