// The provider interface and the shapes around it (ADR-0015). Pure types: the pipeline knows nothing else about a
// model. A provider turns (fixed prompt, document text) into raw text plus usage; everything after that (validation,
// checks, merge, budget, storage) is ours and identical for the live and the recorded provider.

/** What a provider is asked. `document` is already redacted and wrapped as data (see prompt.ts). */
export interface ProviderInput {
  readonly promptVersion: string;
  /** The fixed system part of the prompt: the same bytes for every document (cache-friendly). */
  readonly system: string;
  /** The user message: the document, last, clearly marked as data. */
  readonly document: string;
}

export interface ProviderOptions {
  readonly signal?: AbortSignal;
  /** Hard cap on generated tokens. */
  readonly maxTokens: number;
}

export interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Tokens written to the prompt cache (billed above the input price). 0 when not reported. */
  readonly cacheWriteTokens: number;
  /** Tokens read from the prompt cache (billed below the input price). 0 when not reported. */
  readonly cacheReadTokens: number;
}

export const NO_USAGE: Usage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
};

/** Why a provider gave no answer. Codes only, never a message: a message can quote the document. */
export const PROVIDER_FAILURES = [
  'unavailable', // disabled, or no key
  'timeout',
  'network',
  'rate_limited', // 429 after all retries
  'http_5xx', // after all retries
  'http_4xx', // never retried
  'refusal',
  'max_tokens',
  'empty',
] as const;
export type ProviderFailure = (typeof PROVIDER_FAILURES)[number];

export type ProviderOutcome =
  | {
      readonly ok: true;
      /** The model's text, exactly as returned. Untrusted until validate.ts accepted it. */
      readonly raw: string;
      readonly usage: Usage;
      readonly latencyMs: number;
    }
  | {
      readonly ok: false;
      readonly code: ProviderFailure;
      /** Tokens the failed call may still have used (a truncated answer is billed). */
      readonly usage: Usage;
      readonly latencyMs: number;
    };

export interface ExtractionProvider {
  /** Stable name of the provider kind, e.g. `anthropic`, `recorded`, `disabled`. Stored with every call. */
  readonly id: string;
  /** The model the provider talks to. The recorded provider answers for exactly this model. */
  readonly model: string;
  extract(input: ProviderInput, options: ProviderOptions): Promise<ProviderOutcome>;
}

/** Why an answer was not used. Stored with the call; the answer itself is not. */
export const REJECTION_CODES = [
  'invalid_json',
  'schema', // unknown key, wrong type, bad value
  'too_many_lines',
  'checks_failed', // the deterministic checks refused it (sums, VAT, dates)
] as const;
export type RejectionCode = (typeof REJECTION_CODES)[number];

/** How a call ended, for the table and the metrics. */
export const CALL_OUTCOMES = [
  'accepted', // validated and passed the checks
  'rejected', // validated nothing: see RejectionCode
  'failed', // the provider gave no answer: see ProviderFailure
] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];
