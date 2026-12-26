import { readFileSync } from 'node:fs';

import { ExtractionResultSchema } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import { expectedJson, expectedPath, fixturePath } from './generate.js';
import { compare } from './metrics.js';
import { render } from './render.js';
import { BaselineSchema, check, type Report } from './run.js';
import { SKONTO_SPECS } from './skonto-specs.js';
import { SPECS } from './specs.js';

// The eval's own correctness: committed fixtures are exactly what the generator makes, the metrics count wrong
// apart from missing, and the gate refuses a drop. The eval run itself is `pnpm --filter @durchschlag/eval
// eval:check` (CI step), because it needs the built worker for the PDF child process.

describe('fixtures', () => {
  it('has 12 fixtures over DOCX, XLSX and PDF, one of them without a text layer', () => {
    expect(SPECS).toHaveLength(12);
    expect(new Set(SPECS.map((s) => s.format))).toEqual(new Set(['docx', 'xlsx', 'pdf']));
    expect(SPECS.filter((s) => s.layout === 'image')).toHaveLength(1);
  });

  it.each(SPECS.map((s) => [s.id, s] as const))('%s: committed bytes equal a fresh generation', (_, spec) => {
    expect(render(spec).equals(readFileSync(fixturePath(spec.id, spec.format)))).toBe(true);
    expect(readFileSync(expectedPath(spec.id), 'utf8')).toBe(expectedJson(spec.id));
  });

  it('contains no real-looking payment data in the expected results: no field for it exists', () => {
    for (const spec of SPECS) {
      const text = readFileSync(expectedPath(spec.id), 'utf8');
      expect(text).not.toMatch(/iban|bic|DE89/i);
    }
  });
});

describe('Skonto fixtures', () => {
  it.each(SKONTO_SPECS.map((s) => [s.id, s] as const))(
    '%s: committed bytes equal a fresh generation',
    (_, spec) => {
      expect(render(spec).equals(readFileSync(fixturePath(spec.id, spec.format)))).toBe(true);
    },
  );
});

describe('metrics', () => {
  const v = (value: string, confidence = 0.9) => ({ value, confidence });
  const expected = ExtractionResultSchema.parse({
    issueDate: v('2026-12-14'),
    lines: [{ name: v('Brot'), quantity: v('2'), unitPrice: v('4.50') }],
  });

  it('counts correct, wrong (flagged or not), missing and spurious separately', () => {
    const actual = ExtractionResultSchema.parse({
      issueDate: v('2026-12-15'), // wrong, looked certain
      dueDate: v('2027-01-01', 0.5), // spurious, flagged
      lines: [{ name: v('brot '), quantity: v('2.0000'), unitPrice: v('4.5', 0.5) }],
    });
    const { counts } = compare(expected, actual);
    expect(counts).toMatchObject({
      expected: 4,
      correct: 3,
      wrong: 1,
      wrongUnflagged: 1,
      wrongFlagged: 1,
      missing: 0,
      spurious: 1,
    });
  });

  it('a missing value is not a wrong one', () => {
    const { counts } = compare(expected, ExtractionResultSchema.parse({ lines: [] }));
    expect(counts).toMatchObject({ missing: 4, wrong: 0, spurious: 0, correct: 0 });
  });
});

describe('gate', () => {
  const baseline = BaselineSchema.parse(JSON.parse(readFileSync(new URL('../baseline.json', import.meta.url), 'utf8')));
  const report = (precision: number, recall: number, template: number, unflagged: number): Report =>
    ({
      cold: { precision, recall, counts: { wrongUnflagged: unflagged } },
      template: { precision: 1, recall: template, counts: { wrongUnflagged: 0 } },
    }) as unknown as Report;

  it('passes at the baseline and fails on any drop, including one wrong value that looked certain', () => {
    const at = report(baseline.coldPrecision, baseline.coldRecall, baseline.templateRecall, baseline.maxWrongUnflagged);
    expect(check(at, baseline)).toEqual([]);
    expect(check(report(baseline.coldPrecision - 0.01, baseline.coldRecall, baseline.templateRecall, 0), baseline)).toHaveLength(1);
    expect(check(report(baseline.coldPrecision, baseline.coldRecall - 0.01, baseline.templateRecall, 0), baseline)).toHaveLength(1);
    expect(check(report(baseline.coldPrecision, baseline.coldRecall, baseline.templateRecall - 0.01, 0), baseline)).toHaveLength(1);
    expect(check(report(baseline.coldPrecision, baseline.coldRecall, baseline.templateRecall, baseline.maxWrongUnflagged + 1), baseline)).toHaveLength(1);
  });
});
