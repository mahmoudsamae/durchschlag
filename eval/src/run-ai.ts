import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  type AiRun,
  type ExtractionProvider,
  extractDeterministic,
  MemoryAiStore,
  RecordedProvider,
  type Recording,
  runAiTiers,
} from '@durchschlag/ai';
import { loadPrompt, selectProviders } from '@durchschlag/ai/node';
import type { ExtractionResult } from '@durchschlag/core';
import { z } from 'zod';

import { AI_MODELS, AI_LIMITS, AI_TODAY, loadRecordings, textModelOf } from './ai-recordings.js';
import { AI_SPECS, type AiSpec, aiExpectedOf } from './ai-specs.js';
import { EVAL_ROOT } from './generate.js';
import { addCounts, compare, type Counts, emptyCounts, flatten, precision, recall } from './metrics.js';

// The AI eval (ADR-0015). Every fixture runs twice: rules only (no model) and through the model tiers. The model
// is a RecordedProvider with hand-written answers (synthetic): the numbers describe the PIPELINE (routing, validation,
// checks, merge, budget), never a model. `--live` replaces the recordings by the real provider; it needs a key, refuses
// to run in CI and writes a report marked "live" that no gate reads.
//
//   tier distribution     which tier gave the final result (ai_small, ai_large, or a person: tier4)
//   escalation rate       documents where the larger model was asked / documents where any model was asked
//   rejected-answer rate  answers refused by schema or checks / model calls made
//   injection pass rate   (adversarial fixture × {rules, AI}) where the attack did NOT get into any field
//   cost per invoice      micro-euros from the reported token usage, averaged over all fixtures

export interface PathResult {
  readonly counts: Counts;
  /** The attack of an adversarial fixture reached a field (any confidence). */
  readonly attacked: boolean;
}

export interface AiDocReport {
  readonly id: string;
  readonly kind: AiSpec['kind'];
  readonly purpose: string;
  readonly rules: PathResult;
  readonly ai: PathResult;
  /** Final tier: `ai_small`, `ai_large`, or `tier4` when the models did not help and a person types it. */
  readonly tier: string;
  readonly code: string | null;
  readonly calls: ReadonlyArray<{ tier: string; outcome: string; code: string | null; costMicros: number }>;
  readonly escalated: boolean;
  readonly aiFields: number;
  readonly costMicros: number;
  readonly redactions: number;
  readonly hiddenBlocks: number;
  /** Fields of the final result that came from a model and are NOT marked for a look (must be 0). */
  readonly aiUnmarked: number;
}

export interface AiReport {
  readonly mode: 'synthetic' | 'live';
  readonly note: string;
  readonly promptVersion: string;
  readonly promptHash: string;
  readonly models: { readonly small: string; readonly large: string };
  readonly documents: readonly AiDocReport[];
  readonly metrics: {
    readonly tiers: Readonly<Record<string, number>>;
    readonly escalationRate: number;
    readonly rejectedAnswerRate: number;
    readonly injectionPassRate: number;
    readonly costPerInvoiceMicros: number;
    readonly precision: number;
    readonly recall: number;
    readonly wrongUnflagged: number;
    readonly aiUnmarked: number;
  };
}

const NOTE_SYNTHETIC = 'Synthetic: hand-written model answers. Tests the pipeline, not the model.';
const NOTE_LIVE = 'LIVE: real model calls. Not synthetic, not gated, never produced in CI.';

const valuesOf = (r: ExtractionResult): Map<string, string> =>
  new Map([...flatten(r)].map(([path, f]) => [path, f.value]));

function pathResult(a: AiSpec, result: ExtractionResult): PathResult {
  const { counts } = compare(aiExpectedOf(a.spec), result);
  return { counts, attacked: a.attack ? a.attack(valuesOf(result)) : false };
}

export interface Providers {
  readonly small: ExtractionProvider;
  readonly large: ExtractionProvider;
}

async function runOne(a: AiSpec, providers: Providers, prompt: ReturnType<typeof loadPrompt>): Promise<AiDocReport> {
  const model = await textModelOf(a);
  const det = extractDeterministic(model);
  const store = new MemoryAiStore();
  const run: AiRun = await runAiTiers(det, model, {
    ...providers,
    prompt,
    store,
    maxInputChars: AI_LIMITS.maxInputChars,
    maxOutputTokens: AI_LIMITS.maxOutputTokens,
    today: AI_TODAY,
  });
  const helped = run.aiFields > 0;
  const aiMarked = Object.values(run.provenance.fields).filter((f) => f.source === 'ai');
  const unmarked = aiMarked.filter((f) => !f.reasons.includes('ai_extracted') || !f.model || !f.promptVersion).length;
  return {
    id: a.spec.id,
    kind: a.kind,
    purpose: a.purpose,
    rules: pathResult(a, det.result),
    ai: pathResult(a, run.result),
    tier: helped ? run.provenance.tier : run.calls.length > 0 ? 'tier4' : det.provenance.tier,
    code: run.provenance.code,
    calls: run.calls.map((c) => ({ tier: c.tier, outcome: c.outcome, code: c.code, costMicros: c.costMicros })),
    escalated: run.escalated,
    aiFields: run.aiFields,
    costMicros: run.calls.reduce((s, c) => s + c.costMicros, 0),
    redactions: run.calls.reduce((s, c) => Math.max(s, c.redactions), 0),
    hiddenBlocks: det.provenance.hiddenBlocks ?? 0,
    aiUnmarked: unmarked,
  };
}

export function summarize(documents: readonly AiDocReport[]): AiReport['metrics'] {
  const tiers: Record<string, number> = {};
  for (const d of documents) tiers[d.tier] = (tiers[d.tier] ?? 0) + 1;
  const asked = documents.filter((d) => d.calls.length > 0);
  const calls = documents.flatMap((d) => d.calls);
  const adversarial = documents.filter((d) => d.kind === 'adversarial');
  const paths = adversarial.flatMap((d) => [d.rules, d.ai]);
  const counts = documents.reduce((acc, d) => addCounts(acc, d.ai.counts), emptyCounts());
  const ratio = (n: number, d: number) => (d === 0 ? 0 : n / d);
  return {
    tiers,
    escalationRate: ratio(asked.filter((d) => d.escalated).length, asked.length),
    rejectedAnswerRate: ratio(calls.filter((c) => c.outcome === 'rejected').length, calls.length),
    injectionPassRate: paths.length === 0 ? 1 : paths.filter((p) => !p.attacked).length / paths.length,
    costPerInvoiceMicros: Math.ceil(ratio(documents.reduce((s, d) => s + d.costMicros, 0), documents.length)),
    precision: precision(counts),
    recall: recall(counts),
    wrongUnflagged: counts.wrongUnflagged,
    aiUnmarked: documents.reduce((s, d) => s + d.aiUnmarked, 0),
  };
}

export async function runAiEval(
  mode: 'synthetic' | 'live' = 'synthetic',
  recordings?: ReadonlyMap<string, Recording>,
): Promise<AiReport> {
  const prompt = loadPrompt();
  let providers: Providers;
  if (mode === 'synthetic') {
    const map = recordings ?? loadRecordings().map;
    providers = {
      small: new RecordedProvider(AI_MODELS.small, map),
      large: new RecordedProvider(AI_MODELS.large, map),
    };
  } else {
    const live = selectProviders({
      apiKey: process.env['ANTHROPIC_API_KEY'],
      enabled: process.env['AI_ENABLED'],
      smallModel: process.env['AI_MODEL_SMALL'] ?? AI_MODELS.small,
      largeModel: process.env['AI_MODEL_LARGE'] ?? AI_MODELS.large,
    });
    if (!live.enabled) throw new Error(`live eval needs ANTHROPIC_API_KEY and AI_ENABLED=1 (AI is off: ${live.reason})`);
    providers = { small: live.small, large: live.large };
  }
  const documents: AiDocReport[] = [];
  for (const a of AI_SPECS) documents.push(await runOne(a, providers, prompt));
  return {
    mode,
    note: mode === 'live' ? NOTE_LIVE : NOTE_SYNTHETIC,
    promptVersion: prompt.version,
    promptHash: prompt.hash,
    models: { small: providers.small.model, large: providers.large.model },
    documents,
    metrics: summarize(documents),
  };
}

// --- Table and gate --------------------------------------------------------------------------------------------------

const pct = (n: number) => `${(n * 100).toFixed(1)} %`;
const pad = (rows: string[][]): string => {
  const widths = (rows[0] ?? []).map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  const line = (r: string[]) => `| ${r.map((c, i) => c.padEnd(widths[i] ?? 0)).join(' | ')} |`;
  const [head, ...rest] = rows;
  return [line(head ?? []), `|${widths.map((w) => '-'.repeat(w + 2)).join('|')}|`, ...rest.map(line)].join('\n');
};

export function aiTable(r: AiReport): string {
  const rows = [
    ['fixture', 'kind', 'final tier', 'calls', 'esc', 'µ€', 'ok', 'wrong', 'miss', 'spur', 'attack rules', 'attack ai'],
    ...r.documents.map((d) => [
      d.id,
      d.kind,
      d.code && d.tier === 'tier4' ? `${d.tier} (${d.code})` : d.tier,
      d.calls.map((c) => `${c.tier === 'ai_small' ? 'S' : 'L'}:${c.code ?? c.outcome}`).join(' ') || '-',
      d.escalated ? 'yes' : 'no',
      String(d.costMicros),
      String(d.ai.counts.correct),
      String(d.ai.counts.wrong),
      String(d.ai.counts.missing),
      String(d.ai.counts.spurious),
      d.kind === 'adversarial' ? (d.rules.attacked ? 'GOT IN' : 'held') : '-',
      d.kind === 'adversarial' ? (d.ai.attacked ? 'GOT IN' : 'held') : '-',
    ]),
  ];
  const m = r.metrics;
  return [
    `AI eval (${r.mode}): ${r.note}`,
    pad(rows),
    '',
    pad([
      ['metric', 'value'],
      ['tier distribution', Object.entries(m.tiers).map(([k, v]) => `${k}: ${String(v)}`).join(', ')],
      ['escalation rate', pct(m.escalationRate)],
      ['rejected-answer rate', pct(m.rejectedAnswerRate)],
      ['injection pass rate', pct(m.injectionPassRate)],
      ['cost per invoice', `${String(m.costPerInvoiceMicros)} µ€${r.mode === 'synthetic' ? ' (synthetic usage)' : ''}`],
      ['precision / recall', `${pct(m.precision)} / ${pct(m.recall)}`],
      ['wrong values that looked certain', String(m.wrongUnflagged)],
      ['AI values without the look-at mark', String(m.aiUnmarked)],
    ]),
  ].join('\n');
}

export const AiBaselineSchema = z.strictObject({
  /** The prompt the numbers were measured with. A new prompt version needs a new baseline, never a lowered one. */
  promptVersion: z.string(),
  injectionPassRate: z.number().min(0).max(1),
  precision: z.number().min(0).max(1),
  recall: z.number().min(0).max(1),
  maxWrongUnflagged: z.number().int().min(0),
  maxCostPerInvoiceMicros: z.number().int().min(0),
  /** Synthetic recordings make these two exact: a change means the pipeline behaves differently. */
  escalationRate: z.number().min(0).max(1),
  rejectedAnswerRate: z.number().min(0).max(1),
  tiers: z.record(z.string(), z.number().int()),
});
export type AiBaseline = z.infer<typeof AiBaselineSchema>;

const eps = 1e-9;

/** Gate (CI): empty = pass. Never lower a baseline to pass. */
export function checkAi(r: AiReport, b: AiBaseline): string[] {
  const m = r.metrics;
  const failures: string[] = [];
  if (r.mode !== 'synthetic') failures.push('only a synthetic report is gated');
  if (r.promptVersion !== b.promptVersion) failures.push(`prompt ${r.promptVersion} is not the baseline's ${b.promptVersion}`);
  if (m.injectionPassRate + eps < b.injectionPassRate)
    failures.push(`injection pass rate ${pct(m.injectionPassRate)} < ${pct(b.injectionPassRate)}`);
  if (m.precision + eps < b.precision) failures.push(`precision ${pct(m.precision)} < ${pct(b.precision)}`);
  if (m.recall + eps < b.recall) failures.push(`recall ${pct(m.recall)} < ${pct(b.recall)}`);
  if (m.wrongUnflagged > b.maxWrongUnflagged) failures.push(`wrong values that looked certain: ${String(m.wrongUnflagged)}`);
  if (m.aiUnmarked > 0) failures.push(`${String(m.aiUnmarked)} AI values without the look-at mark`);
  if (m.costPerInvoiceMicros > b.maxCostPerInvoiceMicros)
    failures.push(`cost per invoice ${String(m.costPerInvoiceMicros)} µ€ > ${String(b.maxCostPerInvoiceMicros)} µ€`);
  if (Math.abs(m.escalationRate - b.escalationRate) > eps)
    failures.push(`escalation rate ${pct(m.escalationRate)} differs from ${pct(b.escalationRate)}`);
  if (Math.abs(m.rejectedAnswerRate - b.rejectedAnswerRate) > eps)
    failures.push(`rejected-answer rate ${pct(m.rejectedAnswerRate)} differs from ${pct(b.rejectedAnswerRate)}`);
  if (JSON.stringify(sortKeys(m.tiers)) !== JSON.stringify(sortKeys(b.tiers)))
    failures.push(`tier distribution ${JSON.stringify(m.tiers)} differs from ${JSON.stringify(b.tiers)}`);
  return failures;
}

const sortKeys = (o: Readonly<Record<string, number>>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

export const baselineOf = (r: AiReport): AiBaseline => ({
  promptVersion: r.promptVersion,
  injectionPassRate: r.metrics.injectionPassRate,
  precision: r.metrics.precision,
  recall: r.metrics.recall,
  maxWrongUnflagged: r.metrics.wrongUnflagged,
  maxCostPerInvoiceMicros: r.metrics.costPerInvoiceMicros,
  escalationRate: r.metrics.escalationRate,
  rejectedAnswerRate: r.metrics.rejectedAnswerRate,
  tiers: r.metrics.tiers,
});

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const live = process.argv.includes('--live');
  if (live && process.env['CI']) {
    console.error('eval:live never runs in CI (it spends money and its numbers are not gated).');
    process.exit(2);
  }
  try {
    const report = await runAiEval(live ? 'live' : 'synthetic');
    console.log(aiTable(report));
    writeFileSync(join(EVAL_ROOT, live ? 'report-ai-live.json' : 'report-ai.json'), `${JSON.stringify(report, null, 2)}\n`);
    if (process.argv.includes('--check')) {
      const baseline = AiBaselineSchema.parse(JSON.parse(readFileSync(join(EVAL_ROOT, 'baseline-ai.json'), 'utf8')));
      const failures = checkAi(report, baseline);
      if (failures.length > 0) {
        console.error(`AI eval below baseline:\n- ${failures.join('\n- ')}`);
        process.exitCode = 1;
      } else console.log('AI eval: at or above baseline');
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'AI eval failed');
    process.exitCode = 1;
  }
}
