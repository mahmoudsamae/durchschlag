import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { costMicros, estimateMicros, isPriced, PRICES, UnpricedModelError } from './cost.js';

const usage = (
  inputTokens: number,
  outputTokens: number,
  cacheWriteTokens = 0,
  cacheReadTokens = 0,
) => ({
  inputTokens,
  outputTokens,
  cacheWriteTokens,
  cacheReadTokens,
});

describe('prices.json', () => {
  it('has a date and the source URL of the prices', () => {
    expect(PRICES.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(PRICES.source).toBe('https://platform.claude.com/docs/en/about-claude/pricing');
  });

  it('prices only models that exist in the installed SDK types (messages.d.ts, `export type Model`)', () => {
    const require = createRequire(import.meta.url);
    // The package does not export its package.json: walk up from the entry point to the folder with the types.
    let dir = dirname(require.resolve('@anthropic-ai/sdk'));
    while (!existsSync(join(dir, 'resources', 'messages', 'messages.d.ts'))) {
      const parent = dirname(dir);
      if (parent === dir) throw new Error('SDK types not found');
      dir = parent;
    }
    const types = readFileSync(join(dir, 'resources', 'messages', 'messages.d.ts'), 'utf8');
    const union = /export type Model = ([^;]+);/.exec(types)?.[1];
    expect(union).toBeDefined();
    for (const model of Object.keys(PRICES.models)) expect(union).toContain(`'${model}'`);
  });
});

describe('costMicros', () => {
  it('Haiku 5.5: 10 000 input and 1 000 output tokens = 1 000 + 500 micro-euros', () => {
    // 10 000 x 0.10 + 1 000 x 0.50 micro-USD, counted 1 : 1 as micro-euros.
    expect(costMicros('claude-haiku-5-5', usage(10_000, 1_000))).toBe(1_500);
  });

  it('Sonnet 5.5: 10 000 input and 1 000 output tokens = 20 000 + 10 000 micro-euros', () => {
    expect(costMicros('claude-sonnet-5-5', usage(10_000, 1_000))).toBe(30_000);
  });

  it('prices cache writes above and cache reads below the input price', () => {
    // Sonnet: 1 000 x 2.50 + 1 000 x 0.10 = 2 600
    expect(costMicros('claude-sonnet-5-5', usage(0, 0, 1_000, 1_000))).toBe(2_600);
  });

  it('rounds up and never returns less than the exact cost', () => {
    // Haiku: 1 token in = 0.1 micro-USD, rounded up to 1.
    expect(costMicros('claude-haiku-5-5', usage(1, 0))).toBe(1);
    expect(costMicros('claude-haiku-5-5', usage(0, 0))).toBe(0);
  });

  it('uses the long-prompt row of Haiku above 100 000 prompt tokens, cache tokens included', () => {
    expect(costMicros('claude-haiku-5-5', usage(100_000, 0))).toBe(10_000);
    expect(costMicros('claude-haiku-5-5', usage(100_001, 0))).toBe(50_001);
    expect(costMicros('claude-haiku-5-5', usage(50_000, 0, 0, 50_001))).toBe(25_000 + 2_501);
  });

  it('refuses a model without a price', () => {
    expect(isPriced('claude-haiku-5-5')).toBe(true);
    expect(isPriced('claude-nothing')).toBe(false);
    expect(() => costMicros('claude-nothing', usage(1, 1))).toThrow(UnpricedModelError);
  });
});

describe('estimateMicros', () => {
  it('counts half a token per character plus the full output allowance, and is above the real cost', () => {
    const estimate = estimateMicros('claude-haiku-5-5', 20_000, 4_096);
    // 10 000 tokens x 0.10 + 4 096 x 0.50
    expect(estimate).toBe(1_000 + 2_048);
    expect(estimate).toBeGreaterThan(costMicros('claude-haiku-5-5', usage(6_000, 800)));
  });
});
