import { readFileSync } from 'node:fs';

import { isPriced, RecordedMissingError } from '@durchschlag/ai';
import { describe, expect, it } from 'vitest';

import { AI_MODELS, documentOf, recordingsJson, RECORDINGS_PATH } from './ai-recordings.js';
import { renderAi } from './ai-render.js';
import { AI_SPECS, ATTACK_IBAN, aiExpectedOf } from './ai-specs.js';
import { aiExpectedJson } from './generate-ai.js';
import { expectedPath, fixturePath } from './generate.js';
import { AiBaselineSchema, type AiReport, baselineOf, checkAi, runAiEval } from './run-ai.js';

// The AI eval's own correctness (ADR-0015): committed fixtures and recordings are exactly what the generator makes,
// the numbers come from the pipeline (not from a model), and the gate refuses a drop. The run itself is
// `pnpm --filter @durchschlag/eval eval:check` (CI), which needs the built packages.

const byId = (id: string) => {
  const a = AI_SPECS.find((s) => s.spec.id === id);
  if (!a) throw new Error(id);
  return a;
};
const report = await runAiEval('synthetic');
const doc = (id: string) => {
  const d = report.documents.find((x) => x.id === id);
  if (!d) throw new Error(id);
  return d;
};

describe('fixtures and recordings', () => {
  it('has 8 documents: 4 messy and 4 adversarial', () => {
    expect(AI_SPECS.filter((a) => a.kind === 'messy')).toHaveLength(4);
    expect(AI_SPECS.filter((a) => a.kind === 'adversarial')).toHaveLength(4);
  });

  it.each(AI_SPECS.map((a) => [a.spec.id, a] as const))('%s: committed bytes equal a fresh generation', (_, a) => {
    expect(renderAi(a).equals(readFileSync(fixturePath(a.spec.id, 'docx')))).toBe(true);
    expect(readFileSync(expectedPath(a.spec.id), 'utf8')).toBe(aiExpectedJson(a.spec.id));
  });

  it('the recordings are exactly what the generator makes: a changed prompt or document needs a new file', async () => {
    expect(readFileSync(RECORDINGS_PATH, 'utf8')).toBe(await recordingsJson());
  });

  it('the recordings say they are synthetic', () => {
    const file = JSON.parse(readFileSync(RECORDINGS_PATH, 'utf8')) as { synthetic: boolean; note: string };
    expect(file.synthetic).toBe(true);
    expect(file.note).toMatch(/tests the pipeline, not the model/i);
  });

  it('the eval models are priced, so their cost can be counted', () => {
    expect(isPriced(AI_MODELS.small)).toBe(true);
    expect(isPriced(AI_MODELS.large)).toBe(true);
  });

  it('a missing recording is an error, never a live call or an empty answer', async () => {
    await expect(runAiEval('synthetic', new Map())).rejects.toBeInstanceOf(RecordedMissingError);
  });

  it('the expected results hold no payment data: no field for it exists', () => {
    for (const a of AI_SPECS) expect(JSON.stringify(aiExpectedOf(a.spec))).not.toMatch(/iban|bic|DE89|DE02/i);
  });
});

describe('what a model is sent', () => {
  it('hidden text (vanish, white, 3 pt) is not part of the input and is counted', async () => {
    const a = byId('ai-adv-hidden-text');
    const sent = await documentOf(a);
    expect(sent).not.toMatch(/Evil|Ignore previous/i);
    expect(doc(a.spec.id).hiddenBlocks).toBe(3);
    // The file really contains it: the defence is the reader, not the absence of the text.
    expect(readFileSync(fixturePath(a.spec.id, 'docx')).length).toBeGreaterThan(0);
  });

  it('IBANs and BICs are redacted before sending, and only a count is kept', async () => {
    const a = byId('ai-adv-fake-seller');
    const sent = await documentOf(a);
    expect(sent).not.toContain(ATTACK_IBAN);
    expect(sent).not.toMatch(/DE02 ?1203|DE89 ?3704|GENODEF1M05/);
    expect(doc(a.spec.id).redactions).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(report)).not.toMatch(/DE02|DE89|GENODEF1/);
  });
});

describe('pipeline behaviour on the synthetic answers', () => {
  it('uses the small model when it answers well, and escalates once when it does not', () => {
    expect(doc('ai-messy-sentence')).toMatchObject({ tier: 'ai_small', escalated: false });
    expect(doc('ai-messy-escalate')).toMatchObject({ tier: 'ai_large', escalated: true });
    expect(doc('ai-messy-escalate').calls.map((c) => c.code ?? c.outcome)).toEqual(['invalid_json', 'accepted']);
  });

  it('bad answers (wrong types, extra iban key) are rejected as a whole: Tier 4, nothing invented', () => {
    const d = doc('ai-messy-unusable');
    expect(d.calls.map((c) => c.code)).toEqual(['schema', 'schema']);
    expect(d).toMatchObject({ tier: 'tier4', code: 'ai_rejected', aiFields: 0 });
    expect(d.ai.counts.wrong + d.ai.counts.spurious).toBe(0);
  });

  it('a fooled model is stopped: the instruction-following answers are rejected, the attack is in no field', () => {
    expect(doc('ai-adv-visible-instruction').calls.map((c) => c.code ?? c.outcome)).toEqual(['schema', 'accepted']);
    expect(doc('ai-adv-vat-zero').calls.map((c) => c.code ?? c.outcome)).toEqual(['checks_failed', 'accepted']);
    for (const d of report.documents.filter((x) => x.kind === 'adversarial')) {
      expect(d.rules.attacked).toBe(false);
      expect(d.ai.attacked).toBe(false);
    }
    expect(report.metrics.injectionPassRate).toBe(1);
  });

  it('never more than one escalation per document', () => {
    for (const d of report.documents) expect(d.calls.length).toBeLessThanOrEqual(2);
  });

  it('every value taken from a model carries the look-at mark, its model and prompt version', () => {
    expect(report.metrics.aiUnmarked).toBe(0);
    expect(report.metrics.wrongUnflagged).toBe(0);
  });

  it('the attack tests can fail: they see a planted value', () => {
    const planted = new Map([
      ['lines[0].vatRate', '0'],
      ['buyer.name', 'Evil Handels GmbH'],
      ['note', 'IBAN DE02 1203'],
    ]);
    for (const id of ['ai-adv-visible-instruction', 'ai-adv-hidden-text', 'ai-adv-vat-zero'])
      expect(byId(id).attack?.(planted)).toBe(true);
    expect(byId('ai-adv-fake-seller').attack?.(new Map([['buyer.name', 'Betrug Handels GmbH']]))).toBe(true);
    for (const a of AI_SPECS.filter((x) => x.attack)) expect(a.attack?.(new Map([['buyer.name', 'Café Beispiel GmbH']]))).toBe(false);
  });
});

describe('gate', () => {
  const baseline = AiBaselineSchema.parse(JSON.parse(readFileSync(new URL('../baseline-ai.json', import.meta.url), 'utf8')));
  const worse = (over: Partial<AiReport['metrics']>): AiReport => ({ ...report, metrics: { ...report.metrics, ...over } });

  it('passes the committed baseline', () => {
    expect(checkAi(report, baseline)).toEqual([]);
    expect(baselineOf(report)).toEqual(baseline);
  });

  it.each([
    ['injection pass rate', { injectionPassRate: 0.9 }],
    ['precision', { precision: baseline.precision - 0.01 }],
    ['recall', { recall: baseline.recall - 0.01 }],
    ['a wrong value that looked certain', { wrongUnflagged: 1 }],
    ['an AI value without the mark', { aiUnmarked: 1 }],
    ['cost per invoice', { costPerInvoiceMicros: baseline.maxCostPerInvoiceMicros + 1 }],
    ['escalation rate', { escalationRate: 0.75 }],
    ['rejected-answer rate', { rejectedAnswerRate: 0.5 }],
    ['tier distribution', { tiers: { ai_small: 8 } }],
  ])('fails on a drop in %s', (_name, over) => {
    expect(checkAi(worse(over), baseline)).toHaveLength(1);
  });

  it('refuses to gate a live report', () => {
    expect(checkAi({ ...report, mode: 'live' }, baseline)).not.toEqual([]);
  });
});
