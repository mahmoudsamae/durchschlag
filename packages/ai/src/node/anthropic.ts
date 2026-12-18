import Anthropic from '@anthropic-ai/sdk';

import { toApiJsonSchema } from '../llm/schema.js';
import {
  type ExtractionProvider,
  NO_USAGE,
  type ProviderFailure,
  type ProviderInput,
  type ProviderOptions,
  type ProviderOutcome,
  type Usage,
} from '../llm/types.js';

// The live provider (ADR-0015): the official SDK, one request per attempt, schema-constrained JSON output.
//
// Checked in the installed SDK 1.16.0 (resources/messages/messages.d.ts): `output_config.format` is
// `{ type: 'json_schema', schema }`, `output_config.effort` is `low | medium | high | xhigh | max`, `Usage` has
// `input_tokens`, `output_tokens`, `cache_creation_input_tokens` and `cache_read_input_tokens`, and `stop_reason` can be
// `refusal` or `max_tokens`. The model has no tools and no network: the request carries no `tools`.
//
// Retries are ours, not the SDK's (`maxRetries: 0`): only 429, 5xx and network or timeout errors are retried, with
// exponential backoff and full jitter, honouring `retry-after`. Any other 4xx fails at once: the same request would fail
// again, and it must not be paid for twice. This module is built and tested against its contract with a fake client;
// it has not been run against the real API (there is no key yet).

export interface RetryPolicy {
  /** Attempts in total, the first included. */
  readonly maxAttempts: number;
  readonly baseMs: number;
  readonly maxMs: number;
}

export const DEFAULT_RETRY: RetryPolicy = { maxAttempts: 3, baseMs: 500, maxMs: 8_000 };

/** The part of the SDK client we use, so tests can stand in for it. */
export interface MessagesClient {
  create(
    params: Anthropic.Messages.MessageCreateParamsNonStreaming,
    options?: { timeout?: number; signal?: AbortSignal },
  ): Promise<Anthropic.Messages.Message>;
}

export interface AnthropicProviderOptions {
  readonly model: string;
  readonly client: MessagesClient;
  /** Per request, in milliseconds. */
  readonly timeoutMs?: number;
  readonly retry?: RetryPolicy;
  /** Test hooks. */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly random?: () => number;
  readonly now?: () => number;
}

const realSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });

interface Classified {
  readonly retry: boolean;
  readonly code: ProviderFailure;
  /** Seconds from a `retry-after` header, when present. */
  readonly retryAfterSeconds: number | null;
}

/** Duck-typed on purpose: the SDK's classes carry `status`, `name` and `headers`. */
export function classify(error: unknown): Classified {
  const e = error as { status?: unknown; name?: unknown; headers?: unknown } | null;
  const status = typeof e?.status === 'number' ? e.status : null;
  const name = typeof e?.name === 'string' ? e.name : '';
  let retryAfterSeconds: number | null = null;
  const headers = e?.headers;
  if (headers && typeof (headers as { get?: unknown }).get === 'function') {
    const raw = (headers as { get(name: string): string | null }).get('retry-after');
    const n = raw === null ? NaN : Number(raw);
    if (Number.isFinite(n) && n >= 0) retryAfterSeconds = n;
  }
  if (status === 429) return { retry: true, code: 'rate_limited', retryAfterSeconds };
  if (status !== null && status >= 500) return { retry: true, code: 'http_5xx', retryAfterSeconds };
  if (status !== null && status >= 400)
    return { retry: false, code: 'http_4xx', retryAfterSeconds };
  if (name === 'APIConnectionTimeoutError' || name === 'TimeoutError')
    return { retry: true, code: 'timeout', retryAfterSeconds };
  if (name === 'AbortError' || name === 'APIUserAbortError')
    return { retry: false, code: 'network', retryAfterSeconds };
  // No status: a connection problem.
  return { retry: true, code: 'network', retryAfterSeconds };
}

function usageOf(u: Anthropic.Messages.Usage | undefined): Usage {
  if (!u) return NO_USAGE;
  return {
    inputTokens: u.input_tokens,
    outputTokens: u.output_tokens,
    cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
  };
}

export class AnthropicProvider implements ExtractionProvider {
  readonly id = 'anthropic';
  readonly model: string;
  private readonly client: MessagesClient;
  private readonly timeoutMs: number;
  private readonly retry: RetryPolicy;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly random: () => number;
  private readonly now: () => number;
  private readonly schema = toApiJsonSchema();

  constructor(options: AnthropicProviderOptions) {
    this.model = options.model;
    this.client = options.client;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.retry = options.retry ?? DEFAULT_RETRY;
    this.sleep = options.sleep ?? realSleep;
    this.random = options.random ?? Math.random;
    this.now = options.now ?? (() => performance.now());
  }

  /** Full jitter: a random delay up to base x 2^(attempt-1), capped; never shorter than a `retry-after` asks. */
  private delay(attempt: number, retryAfterSeconds: number | null): number {
    const cap = Math.min(this.retry.maxMs, this.retry.baseMs * 2 ** (attempt - 1));
    const jittered = Math.floor(this.random() * cap);
    const asked = retryAfterSeconds === null ? 0 : Math.min(retryAfterSeconds * 1000, 30_000);
    return Math.max(jittered, asked);
  }

  async extract(input: ProviderInput, options: ProviderOptions): Promise<ProviderOutcome> {
    const started = this.now();
    const params: Anthropic.Messages.MessageCreateParamsNonStreaming = {
      model: this.model,
      max_tokens: options.maxTokens,
      // The fixed part first and cacheable; the document, which differs every time, last.
      system: [{ type: 'text', text: input.system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: input.document }],
      output_config: { effort: 'low', format: { type: 'json_schema', schema: this.schema } },
    };

    let last: ProviderFailure = 'network';
    for (let attempt = 1; attempt <= this.retry.maxAttempts; attempt++) {
      if (options.signal?.aborted) break;
      try {
        const message = await this.client.create(params, {
          timeout: this.timeoutMs,
          ...(options.signal ? { signal: options.signal } : {}),
        });
        const latencyMs = Math.round(this.now() - started);
        const usage = usageOf(message.usage);
        // A refused or truncated answer is billed, so its usage is reported with the failure.
        if (message.stop_reason === 'refusal')
          return { ok: false, code: 'refusal', usage, latencyMs };
        if (message.stop_reason === 'max_tokens')
          return { ok: false, code: 'max_tokens', usage, latencyMs };
        const raw = message.content
          .flatMap((block) => (block.type === 'text' ? [block.text] : []))
          .join('');
        if (raw.trim() === '') return { ok: false, code: 'empty', usage, latencyMs };
        return { ok: true, raw, usage, latencyMs };
      } catch (error) {
        const c = classify(error);
        last = c.code;
        if (!c.retry || attempt === this.retry.maxAttempts) break;
        await this.sleep(this.delay(attempt, c.retryAfterSeconds), options.signal);
      }
    }
    return { ok: false, code: last, usage: NO_USAGE, latencyMs: Math.round(this.now() - started) };
  }
}

/** The real client. `maxRetries: 0`: retrying is this module's job. The key is read by the caller, never logged. */
export function createMessagesClient(apiKey: string): MessagesClient {
  const client = new Anthropic({ apiKey, maxRetries: 0 });
  return { create: (params, options) => client.messages.create(params, options) };
}
