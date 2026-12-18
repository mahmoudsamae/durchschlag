// The model tiers (ADR-0015): provider interface, providers that never touch a network, routing, merge, checks, cost.
// The live provider and the prompt file live in the node entry point (`@durchschlag/ai/node`).

export { ALLOWED_VAT_RATES, CHECK_FAILURES, checkAnswer } from './checks.js';
export type { CheckFailure } from './checks.js';
export { costMicros, estimateMicros, isPriced, PRICES, UnpricedModelError } from './cost.js';
export { mergeAnswer } from './merge.js';
export type { AiMeta, Merged } from './merge.js';
export {
  buildModelInput,
  promptSpec,
  serializeForModel,
  sha256,
  wrapDocument,
} from './prompt.js';
export type { ModelInput, PromptSpec } from './prompt.js';
export {
  DISABLED_ID,
  DisabledProvider,
  RECORDED_ID,
  RecordedMissingError,
  RecordedProvider,
  recordingKey,
} from './providers.js';
export type { Recording } from './providers.js';
export { REDACTED, redact } from './redact.js';
export type { Redacted } from './redact.js';
export { aiAvailable, gapsOf, needsAi, runAiTiers } from './route.js';
export type { AiDeps, AiRun, CallSummary, Gaps } from './route.js';
export { countOptionalProperties, toApiJsonSchema } from './schema.js';
export { MemoryAiStore } from './store.js';
export type { AiStore, CallKey, CallRecord, Reservation, StoredCall } from './store.js';
export { CALL_OUTCOMES, NO_USAGE, PROVIDER_FAILURES, REJECTION_CODES } from './types.js';
export type {
  CallOutcome,
  ExtractionProvider,
  ProviderFailure,
  ProviderInput,
  ProviderOptions,
  ProviderOutcome,
  RejectionCode,
  Usage,
} from './types.js';
export { MAX_AI_ADJUSTMENTS, MAX_AI_LINES, validateAnswer } from './validate.js';
export type { Validated } from './validate.js';
