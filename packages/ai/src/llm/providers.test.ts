import { describe, expect, it } from 'vitest';

import {
  DisabledProvider,
  RecordedMissingError,
  RecordedProvider,
  recordingKey,
  type Recording,
} from './providers.js';
import { sha256 } from './prompt.js';

const input = { promptVersion: 'extract-v1', system: 'S', document: '<<<DOCUMENT\nx\nDOCUMENT>>>' };
const options = { maxTokens: 100 };
const usage = { inputTokens: 10, outputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 0 };

describe('DisabledProvider', () => {
  it('answers "unavailable" and never throws', async () => {
    const p = new DisabledProvider();
    expect(p.id).toBe('disabled');
    expect(await p.extract()).toEqual({
      ok: false,
      code: 'unavailable',
      usage: { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 },
      latencyMs: 0,
    });
  });
});

describe('RecordedProvider', () => {
  const rec: Recording = { raw: '{"lines":[]}', usage, latencyMs: 12, synthetic: true };
  const key = recordingKey('extract-v1', 'claude-haiku-5-5', input.document);

  it('keys a recording by sha256(prompt version, model, input)', () => {
    expect(key).toBe(sha256(`extract-v1\nclaude-haiku-5-5\n${input.document}`));
    expect(recordingKey('extract-v2', 'claude-haiku-5-5', input.document)).not.toBe(key);
    expect(recordingKey('extract-v1', 'claude-sonnet-5-5', input.document)).not.toBe(key);
    expect(recordingKey('extract-v1', 'claude-haiku-5-5', `${input.document} `)).not.toBe(key);
  });

  it('replays the stored answer and counts the call', async () => {
    const p = new RecordedProvider('claude-haiku-5-5', new Map([[key, rec]]));
    expect(await p.extract(input, options)).toEqual({
      ok: true,
      raw: '{"lines":[]}',
      usage,
      latencyMs: 12,
    });
    await p.extract(input, options);
    expect(p.totalCalls).toBe(2);
  });

  it('a missing recording is an error, not a live call and not an empty answer', async () => {
    const p = new RecordedProvider('claude-haiku-5-5', new Map());
    await expect(p.extract(input, options)).rejects.toBeInstanceOf(RecordedMissingError);
    await expect(p.extract(input, options)).rejects.toThrow(/no recording for model claude-haiku-5-5/);
  });

  it('a recording for another model or prompt version is not found', async () => {
    const p = new RecordedProvider('claude-sonnet-5-5', new Map([[key, rec]]));
    await expect(p.extract(input, options)).rejects.toBeInstanceOf(RecordedMissingError);
    const q = new RecordedProvider('claude-haiku-5-5', new Map([[key, rec]]));
    await expect(q.extract({ ...input, promptVersion: 'extract-v2' }, options)).rejects.toBeInstanceOf(
      RecordedMissingError,
    );
  });

  it('the error message holds no document text', async () => {
    const p = new RecordedProvider('claude-haiku-5-5', new Map());
    const secret = { ...input, document: 'IBAN DE89 3704 0044 0532 0130 00' };
    const error = await p.extract(secret, options).catch((e: unknown) => e);
    expect(String((error as Error).message)).not.toContain('DE89');
  });
});
