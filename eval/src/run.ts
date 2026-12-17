import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  emptyExtraction,
  ENGINE_VERSION,
  type DeterministicExtraction,
  extractDeterministic,
  learnTemplate,
} from '@durchschlag/ai';
import {
  type ExtractionResult,
  ExtractionResultSchema,
  INTAKE_MIME,
  isExtractionErrorCode,
  type TextModel,
} from '@durchschlag/core';
import { readTextModel } from '@durchschlag/worker';
import { z } from 'zod';

import { EVAL_ROOT, expectedPath, fixturePath } from './generate.js';
import { addCounts, compare, type Counts, emptyCounts, precision, recall } from './metrics.js';
import { SPECS, type Spec } from './specs.js';

// The eval runner (ADR-0014). For every fixture: read the committed file into a text model (the worker's readers,
// the PDF in its child process), extract deterministically, compare field by field with the committed expected
// result. Two passes:
//   cold      no template: what rules alone achieve on a first document;
//   template  for a fixture with `templateFrom`: a template learned from that sibling's CONFIRMED (expected) result,
//             exactly as "Als Vorlage merken" does, then applied.
// Prints a table, writes eval/report.json. `--check` compares with eval/baseline.json and exits 1 on a drop.

export interface DocumentReport {
  readonly id: string;
  readonly format: string;
  readonly purpose: string;
  readonly pass: 'cold' | 'template';
  readonly tier: string;
  readonly code: string | null;
  readonly ms: number;
  readonly counts: Counts;
  readonly precision: number;
  readonly recall: number;
}

export interface Report {
  readonly engine: string;
  readonly documents: readonly DocumentReport[];
  readonly cold: { readonly counts: Counts; readonly precision: number; readonly recall: number };
  readonly template: { readonly counts: Counts; readonly precision: number; readonly recall: number };
  readonly tiers: Readonly<Record<string, number>>;
}

export const BaselineSchema = z.strictObject({
  engine: z.string(),
  coldPrecision: z.number().min(0).max(1),
  coldRecall: z.number().min(0).max(1),
  templateRecall: z.number().min(0).max(1),
  /** The most wrong values that looked certain (confidence ≥ 0.8) the gate accepts. */
  maxWrongUnflagged: z.number().int().min(0),
});
export type Baseline = z.infer<typeof BaselineSchema>;

const expectedOfFile = (id: string): ExtractionResult =>
  ExtractionResultSchema.parse(JSON.parse(readFileSync(expectedPath(id), 'utf8')));

async function modelOf(spec: Spec): Promise<{ model: TextModel | null; code: string | null }> {
  const bytes = readFileSync(fixturePath(spec.id, spec.format));
  const read = await readTextModel(bytes, INTAKE_MIME[spec.format]);
  return read.ok ? { model: read.model, code: null } : { model: null, code: read.code };
}

function report(spec: Spec, pass: DocumentReport['pass'], x: DeterministicExtraction, ms: number): DocumentReport {
  const { counts } = compare(expectedOfFile(spec.id), x.result);
  return {
    id: spec.id,
    format: spec.format,
    purpose: spec.purpose,
    pass,
    tier: x.provenance.tier,
    code: x.provenance.code,
    ms: Math.round(ms * 10) / 10,
    counts,
    precision: precision(counts),
    recall: recall(counts),
  };
}

export async function runEval(): Promise<Report> {
  const documents: DocumentReport[] = [];
  const models = new Map<string, TextModel | null>();
  for (const spec of SPECS) {
    const started = performance.now();
    const { model, code } = await modelOf(spec);
    const x = model
      ? extractDeterministic(model)
      : emptyExtraction(isExtractionErrorCode(code) ? code : 'text_model_malformed');
    documents.push(report(spec, 'cold', x, performance.now() - started));
    models.set(spec.id, model);
  }
  for (const spec of SPECS) {
    if (!spec.templateFrom) continue;
    const source = models.get(spec.templateFrom);
    const target = models.get(spec.id);
    if (!source || !target) continue;
    const started = performance.now();
    const mapping = learnTemplate(source, expectedOfFile(spec.templateFrom), extractDeterministic(source).locale);
    const x = extractDeterministic(target, mapping);
    documents.push(report(spec, 'template', x, performance.now() - started));
  }
  const total = (pass: DocumentReport['pass']) => {
    const counts = documents.filter((d) => d.pass === pass).reduce((a, d) => addCounts(a, d.counts), emptyCounts());
    return { counts, precision: precision(counts), recall: recall(counts) };
  };
  const tiers: Record<string, number> = {};
  for (const d of documents.filter((d) => d.pass === 'cold')) tiers[d.tier] = (tiers[d.tier] ?? 0) + 1;
  return { engine: ENGINE_VERSION, documents, cold: total('cold'), template: total('template'), tiers };
}

const pct = (n: number) => `${(n * 100).toFixed(1)} %`;

export function table(r: Report): string {
  const head = ['fixture', 'pass', 'tier', 'ms', 'exp', 'ok', 'wrong', 'wrong!', 'miss', 'spur', 'precision', 'recall'];
  const rows = r.documents.map((d) => [
    d.id,
    d.pass,
    d.code ? `${d.tier} (${d.code})` : d.tier,
    d.ms.toFixed(1),
    String(d.counts.expected),
    String(d.counts.correct),
    String(d.counts.wrong),
    String(d.counts.wrongUnflagged),
    String(d.counts.missing),
    String(d.counts.spurious),
    pct(d.precision),
    pct(d.recall),
  ]);
  for (const pass of ['cold', 'template'] as const) {
    const t = r[pass];
    rows.push([
      `TOTAL ${pass}`,
      '',
      '',
      '',
      String(t.counts.expected),
      String(t.counts.correct),
      String(t.counts.wrong),
      String(t.counts.wrongUnflagged),
      String(t.counts.missing),
      String(t.counts.spurious),
      pct(t.precision),
      pct(t.recall),
    ]);
  }
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((row) => (row[i] ?? '').length)));
  const line = (cells: readonly string[]) => `| ${cells.map((c, i) => c.padEnd(widths[i] ?? 0)).join(' | ')} |`;
  return [line(head), `|${widths.map((w) => '-'.repeat(w + 2)).join('|')}|`, ...rows.map(line)].join('\n');
}

/** Gate: every metric at least the baseline. Returns the failures (empty = pass). Never lower a baseline to pass. */
export function check(r: Report, b: Baseline): string[] {
  const failures: string[] = [];
  const eps = 1e-9;
  if (r.cold.precision + eps < b.coldPrecision) failures.push(`cold precision ${pct(r.cold.precision)} < ${pct(b.coldPrecision)}`);
  if (r.cold.recall + eps < b.coldRecall) failures.push(`cold recall ${pct(r.cold.recall)} < ${pct(b.coldRecall)}`);
  if (r.template.recall + eps < b.templateRecall) {
    failures.push(`template recall ${pct(r.template.recall)} < ${pct(b.templateRecall)}`);
  }
  const unflagged = r.cold.counts.wrongUnflagged + r.template.counts.wrongUnflagged;
  if (unflagged > b.maxWrongUnflagged) failures.push(`wrong values that looked certain: ${String(unflagged)} > ${String(b.maxWrongUnflagged)}`);
  return failures;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const result = await runEval();
  console.log(table(result));
  writeFileSync(join(EVAL_ROOT, 'report.json'), `${JSON.stringify(result, null, 2)}\n`);
  if (process.argv.includes('--check')) {
    const baseline = BaselineSchema.parse(JSON.parse(readFileSync(join(EVAL_ROOT, 'baseline.json'), 'utf8')));
    const failures = check(result, baseline);
    if (failures.length > 0) {
      console.error(`eval below baseline:\n- ${failures.join('\n- ')}`);
      process.exitCode = 1;
    } else console.log('eval: at or above baseline');
  }
}
