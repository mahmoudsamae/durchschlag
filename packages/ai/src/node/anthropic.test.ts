import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';

import { toApiJsonSchema } from '../llm/schema.js';
import { AnthropicProvider, classify, type MessagesClient } from './anthropic.js';
import { CURRENT_PROMPT, loadPrompt } from './prompt-file.js';
import { selectProviders } from './index.js';

// The live provider against its contract, with a stand-in for the SDK client. No network, no key.

type Params = Parameters<MessagesClient['create']>[0];
type Message = Awaited<ReturnType<MessagesClient['create']>>;

const message = (over: Record<string, unknown> = {}): Message =>
  ({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: '{"lines":[]}' }],
    usage: {
      input_tokens: 100,
      output_tokens: 20,
      cache_creation_input_tokens: 7,
      cache_read_input_tokens: 3,
    },
    ...over,
  }) as unknown as Message;

class HttpError extends Error {
  constructor(
    readonly status: number | undefined,
    name = 'APIError',
    readonly headers?: { get(n: string): string | null },
  ) {
    super('secret document text must never end up in a log');
    this.name = name;
  }
}

function fake(script: Array<Message | Error>) {
  const calls: Array<{ params: Params; options: unknown }> = [];
  const client: MessagesClient = {
    create(params, options) {
      calls.push({ params, options });
      const next = script.shift();
      if (next === undefined) return Promise.reject(new Error('unexpected extra request'));
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
  };
  const sleeps: number[] = [];
  const provider = new AnthropicProvider({
    model: 'claude-haiku-5-5',
    client,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    random: () => 0.5,
    now: () => 1000,
  });
  return { provider, calls, sleeps };
}

const input = {
  promptVersion: 'extract-v1',
  system: 'SYSTEM',
  document: '<<<DOCUMENT\nx\nDOCUMENT>>>',
};
const options = { maxTokens: 4096 };

describe('request', () => {
  it('sends the fixed prompt as a cacheable system block, the document last, a hard max_tokens, the schema, no tools', async () => {
    const { provider, calls } = fake([message()]);
    await provider.extract(input, options);
    const { params, options: o } = calls[0] ?? { params: undefined, options: undefined };
    expect(params).toMatchObject({
      model: 'claude-haiku-5-5',
      max_tokens: 4096,
      system: [{ type: 'text', text: 'SYSTEM', cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: input.document }],
      output_config: { effort: 'low', format: { type: 'json_schema', schema: toApiJsonSchema() } },
    });
    expect(params).not.toHaveProperty('tools');
    expect(o).toMatchObject({ timeout: 30_000 });
  });

  it('returns the text and the reported usage, cache tokens included', async () => {
    const { provider } = fake([message()]);
    expect(await provider.extract(input, options)).toEqual({
      ok: true,
      raw: '{"lines":[]}',
      usage: { inputTokens: 100, outputTokens: 20, cacheWriteTokens: 7, cacheReadTokens: 3 },
      latencyMs: 0,
    });
  });
});

describe('results that are not an answer', () => {
  it.each([
    ['refusal', 'refusal'],
    ['max_tokens', 'max_tokens'],
  ])('stop reason %s is a failure that still carries the billed usage', async (stop, code) => {
    const { provider } = fake([message({ stop_reason: stop })]);
    const r = await provider.extract(input, options);
    expect(r).toMatchObject({ ok: false, code });
    expect(r.usage.outputTokens).toBe(20);
  });

  it('an answer without text is "empty"', async () => {
    const { provider } = fake([message({ content: [{ type: 'text', text: '  ' }] })]);
    expect(await provider.extract(input, options)).toMatchObject({ ok: false, code: 'empty' });
  });
});

describe('retries', () => {
  it('retries a 429 and a 5xx with exponential backoff and jitter, then succeeds', async () => {
    const { provider, calls, sleeps } = fake([new HttpError(429), new HttpError(503), message()]);
    expect(await provider.extract(input, options)).toMatchObject({ ok: true });
    expect(calls).toHaveLength(3);
    // random() = 0.5: half of base x 2^(attempt-1) = 250 ms, then 500 ms.
    expect(sleeps).toEqual([250, 500]);
  });

  it('honours a retry-after header when it is longer than the backoff', async () => {
    const headers = { get: (n: string) => (n === 'retry-after' ? '4' : null) };
    const { provider, sleeps } = fake([new HttpError(429, 'RateLimitError', headers), message()]);
    await provider.extract(input, options);
    expect(sleeps).toEqual([4000]);
  });

  it('retries a network error and a timeout', async () => {
    const { provider, calls } = fake([
      new HttpError(undefined, 'APIConnectionError'),
      new HttpError(undefined, 'APIConnectionTimeoutError'),
      message(),
    ]);
    expect(await provider.extract(input, options)).toMatchObject({ ok: true });
    expect(calls).toHaveLength(3);
  });

  it('gives up after the last attempt with the code of the last error', async () => {
    const { provider, calls } = fake([new HttpError(500), new HttpError(502), new HttpError(429)]);
    expect(await provider.extract(input, options)).toMatchObject({
      ok: false,
      code: 'rate_limited',
    });
    expect(calls).toHaveLength(3);
  });

  it.each([400, 401, 403, 404, 413, 422])('never retries a %i', async (status) => {
    const { provider, calls, sleeps } = fake([new HttpError(status), message()]);
    expect(await provider.extract(input, options)).toMatchObject({ ok: false, code: 'http_4xx' });
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('does not start a request once aborted', async () => {
    const { provider, calls } = fake([message()]);
    const controller = new AbortController();
    controller.abort();
    expect(await provider.extract(input, { ...options, signal: controller.signal })).toMatchObject({
      ok: false,
    });
    expect(calls).toHaveLength(0);
  });

  it('a failure carries a code only: no message, which could quote the document', async () => {
    const { provider } = fake([new HttpError(400)]);
    const r = await provider.extract(input, options);
    expect(JSON.stringify(r)).not.toContain('secret document text');
  });
});

describe('classify', () => {
  it('maps SDK errors by status, and real SDK classes work too', () => {
    const real = new Anthropic.RateLimitError(
      429,
      { type: 'error' },
      'slow down',
      new Headers({ 'retry-after': '2' }),
    );
    expect(classify(real)).toEqual({ retry: true, code: 'rate_limited', retryAfterSeconds: 2 });
    expect(
      classify(new Anthropic.BadRequestError(400, { type: 'error' }, 'no', new Headers())),
    ).toMatchObject({
      retry: false,
      code: 'http_4xx',
    });
    expect(
      classify(new Anthropic.InternalServerError(500, { type: 'error' }, 'x', new Headers())),
    ).toMatchObject({
      retry: true,
      code: 'http_5xx',
    });
    expect(classify(new Anthropic.APIConnectionError({ message: 'x' }))).toMatchObject({
      retry: true,
      code: 'network',
    });
    expect(classify(new Anthropic.APIConnectionTimeoutError())).toMatchObject({
      retry: true,
      code: 'timeout',
    });
  });
});

describe('selectProviders: off by default', () => {
  const base = {
    apiKey: 'sk-test-not-a-key',
    enabled: '1',
    smallModel: 'claude-haiku-5-5',
    largeModel: 'claude-sonnet-5-5',
  };
  const stub: MessagesClient = { create: () => Promise.reject(new Error('never called')) };

  it('is off without AI_ENABLED=1, even with a key', () => {
    expect(selectProviders({ ...base, enabled: undefined })).toMatchObject({
      enabled: false,
      reason: 'not_enabled',
    });
    expect(selectProviders({ ...base, enabled: '0' })).toMatchObject({
      enabled: false,
      reason: 'not_enabled',
    });
    expect(selectProviders({ ...base, enabled: 'true' })).toMatchObject({
      enabled: false,
      reason: 'not_enabled',
    });
  });

  it('is off without a key, or with an empty one', () => {
    expect(selectProviders({ ...base, apiKey: undefined })).toMatchObject({
      enabled: false,
      reason: 'no_key',
    });
    expect(selectProviders({ ...base, apiKey: '  ' })).toMatchObject({
      enabled: false,
      reason: 'no_key',
    });
  });

  it('is off without models, and with a model that has no price', () => {
    expect(selectProviders({ ...base, smallModel: '' })).toMatchObject({
      enabled: false,
      reason: 'no_model',
    });
    expect(selectProviders({ ...base, largeModel: undefined })).toMatchObject({
      enabled: false,
      reason: 'no_model',
    });
    expect(selectProviders({ ...base, largeModel: 'claude-made-up' })).toMatchObject({
      enabled: false,
      reason: 'unpriced_model',
    });
  });

  it('is on only with all of it, and the disabled providers say "disabled"', () => {
    const on = selectProviders({ ...base, client: stub });
    expect(on).toMatchObject({ enabled: true, reason: 'enabled' });
    expect([on.small.id, on.large.id, on.small.model, on.large.model]).toEqual([
      'anthropic',
      'anthropic',
      'claude-haiku-5-5',
      'claude-sonnet-5-5',
    ]);
    expect(selectProviders({ ...base, enabled: '0' }).small.id).toBe('disabled');
  });
});

describe('prompt file', () => {
  it('is versioned, hashed, and the fixed part is the whole file', () => {
    const p = loadPrompt();
    expect(p.version).toBe(CURRENT_PROMPT);
    expect(p.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(p.text).toContain('<<<DOCUMENT');
    expect(p.text).toContain('untrusted');
    expect(loadPrompt().hash).toBe(p.hash);
  });

  it('refuses a version name that could leave the folder', () => {
    expect(() => loadPrompt('../secrets')).toThrow(/invalid name/);
  });

  it('asks for no bank details and no seller, and names no tool', () => {
    const text = loadPrompt().text.toLowerCase();
    expect(text).toContain('never extract');
    expect(text).toContain('no tools');
  });
});
