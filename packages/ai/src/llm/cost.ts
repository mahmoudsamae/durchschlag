import prices from './prices.json' with { type: 'json' };
import type { Usage } from './types.js';

// What a call costs (ADR-0015). No price is written in logic: `prices.json` holds them with their date and source, and
// cost is computed from the token usage the provider reports. Integer arithmetic only (AGENTS.md rule 6):
//   a price "USD per million tokens" with up to 3 decimals is nano-USD per token (x 1000), so a token count times that
//   is nano-USD; the dated rate EUR per USD (3 decimals, per mille) turns it into micro-euros, rounded UP.
// One micro-euro is a millionth of a euro; a Haiku call on a one-page invoice costs a few hundred.

interface PriceRow {
  readonly input: string;
  readonly output: string;
  readonly cacheWrite5m: string;
  readonly cacheRead: string;
}

interface ModelPrices extends PriceRow {
  readonly longPromptTokens?: number;
  readonly long?: PriceRow;
}

export const PRICES = prices as {
  readonly asOf: string;
  readonly source: string;
  readonly eurPerUsd: string;
  readonly models: Readonly<Record<string, ModelPrices>>;
};

export class UnpricedModelError extends Error {
  constructor(readonly model: string) {
    super('no price for this model in prices.json');
    this.name = 'UnpricedModelError';
  }
}

/** "0.125" → 125 (nano-USD per token); at most 3 decimals. */
function nano(price: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,3}))?$/.exec(price);
  if (!m) throw new Error(`prices.json: not a price with up to 3 decimals: ${price}`);
  return BigInt(m[1] ?? '0') * 1000n + BigInt((m[2] ?? '').padEnd(3, '0'));
}

const perMille = (rate: string): bigint => nano(rate);

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

export const isPriced = (model: string): boolean => Object.hasOwn(PRICES.models, model);

function rowFor(model: string, promptTokens: number): PriceRow {
  const p = PRICES.models[model];
  if (!p) throw new UnpricedModelError(model);
  return p.long && p.longPromptTokens !== undefined && promptTokens > p.longPromptTokens
    ? p.long
    : p;
}

/** Micro-euros for a reported usage, rounded up. */
export function costMicros(model: string, usage: Usage): number {
  const promptTokens = usage.inputTokens + usage.cacheWriteTokens + usage.cacheReadTokens;
  const row = rowFor(model, promptTokens);
  const nanoUsd =
    BigInt(usage.inputTokens) * nano(row.input) +
    BigInt(usage.cacheWriteTokens) * nano(row.cacheWrite5m) +
    BigInt(usage.cacheReadTokens) * nano(row.cacheRead) +
    BigInt(usage.outputTokens) * nano(row.output);
  return Number(ceilDiv(nanoUsd * perMille(PRICES.eurPerUsd), 1_000_000n));
}

/**
 * A conservative upper bound reserved BEFORE a call: every character of the prompt counts as half a token (real text
 * is 3 to 4 characters per token), every output token the call may generate is billed at the output price.
 */
export function estimateMicros(
  model: string,
  promptChars: number,
  maxOutputTokens: number,
): number {
  const inputTokens = Math.ceil(promptChars / 2);
  return costMicros(model, {
    inputTokens,
    outputTokens: maxOutputTokens,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
  });
}
