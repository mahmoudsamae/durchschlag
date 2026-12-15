import type { Cents } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import { DEMO_CASES, demoCase, type DemoCase } from './demo';
import {
  categoryFor,
  confidences,
  evaluate,
  fieldId,
  formFromDemo,
  LOW_CONFIDENCE,
  parseGermanDecimal,
  type ReviewForm,
  targetOfFinding,
} from './model';

const demo = (id: string): DemoCase => {
  const d = demoCase(id);
  if (!d) throw new Error(`no demo ${id}`);
  return d;
};

describe('demo data', () => {
  it('has three cases, each with 2 or 3 low-confidence fields', () => {
    expect(DEMO_CASES.map((d) => d.id)).toEqual(['baeckerei', 'fliesen', 'grafikbuero']);
    for (const d of DEMO_CASES) {
      const low = Object.values(confidences(d)).filter((c) => c < LOW_CONFIDENCE);
      expect(low.length, d.id).toBeGreaterThanOrEqual(2);
      expect(low.length, d.id).toBeLessThanOrEqual(3);
    }
  });

  it('passes every core check as extracted', () => {
    for (const d of DEMO_CASES) {
      const result = evaluate(formFromDemo(d), d);
      expect(result.problems, d.id).toEqual([]);
      expect(result.findings, d.id).toEqual([]);
    }
  });

  it('prints one cent more tax on the bakery original than we compute, and nowhere else', () => {
    expect(evaluate(formFromDemo(demo('baeckerei')), demo('baeckerei')).mismatches).toEqual([
      { key: 'taxTotal', printed: 2631, computed: 2630 },
      { key: 'taxInclusive', printed: 25631, computed: 25630 },
      { key: 'payable', printed: 25631, computed: 25630 },
    ]);
    expect(evaluate(formFromDemo(demo('fliesen')), demo('fliesen')).mismatches).toEqual([]);
  });
});

describe('categoryFor (code decides the VAT category)', () => {
  it('follows the regime, and the rate in the standard regime', () => {
    expect(categoryFor('standard', '19')).toBe('S');
    expect(categoryFor('standard', '0')).toBe('Z');
    expect(categoryFor('reverse-charge', '0')).toBe('AE');
    expect(categoryFor('kleinunternehmer', undefined)).toBe('E');
  });
});

describe('evaluate', () => {
  const bakery = demo('baeckerei');
  const base = formFromDemo(bakery);
  const withLine = (i: number, patch: Partial<ReviewForm['lines'][number]>): ReviewForm => ({
    ...base,
    lines: base.lines.map((l, k) => (k === i ? { ...l, ...patch } : l)),
  });

  it('recomputes totals from the lines', () => {
    const before = evaluate(base, bakery).totals?.lineTotal;
    const after = evaluate(withLine(1, { quantity: '51' }), bakery).totals?.lineTotal;
    expect(before).toBe(23500);
    expect(after).toBe(23620);
  });

  it('reports BR-CO-15 on the printed gross total and points at that field', () => {
    const broken: ReviewForm = {
      ...base,
      printed: { ...base.printed, taxInclusive: 99900 as Cents },
    };
    const findings = evaluate(broken, bakery).findings;
    expect(findings.map((f) => [f.ruleId, f.target])).toContainEqual([
      'BR-CO-15',
      'printed.taxInclusive',
    ]);
  });

  it('reports BR-CO-09 for a buyer VAT id without country prefix', () => {
    const form = { ...base, buyer: { ...base.buyer, vatId: '987654328' } };
    expect(evaluate(form, bakery).findings.map((f) => [f.ruleId, f.target])).toEqual([
      ['BR-CO-09', 'buyer.vatId'],
    ]);
  });

  it('reports unreadable input as a field problem instead of guessing', () => {
    const result = evaluate(withLine(0, { quantity: '2x' }), bakery);
    expect(result.problems).toEqual([{ path: 'lines[0].quantity', problem: 'number' }]);
    expect(result.invoice).toBeUndefined();
  });

  it('never changes a printed amount', () => {
    const result = evaluate(withLine(0, { quantity: '21' }), bakery);
    expect(base.printed.payable).toBe(25631);
    expect(result.mismatches.find((m) => m.key === 'payable')?.printed).toBe(25631);
  });

  it('needs the reverse-charge buyer VAT id (BR-AE-02)', () => {
    const tiles = demo('fliesen');
    const form = formFromDemo(tiles);
    const result = evaluate({ ...form, buyer: { ...form.buyer, vatId: '' } }, tiles);
    expect(result.findings.map((f) => [f.ruleId, f.target])).toContainEqual([
      'BR-AE-02',
      'buyer.vatId',
    ]);
  });
});

describe('helpers', () => {
  it('parses German decimals only', () => {
    expect(parseGermanDecimal('1.234,5')).toBe('1234.5');
    expect(parseGermanDecimal('32,5')).toBe('32.5');
    expect(parseGermanDecimal(' 20 ')).toBe('20');
    expect(parseGermanDecimal('3,x')).toBeUndefined();
    expect(parseGermanDecimal('12.34')).toBeUndefined();
  });

  it('builds DOM ids from form paths', () => {
    expect(fieldId('lines[1].quantity')).toBe('f-lines-1-quantity');
    expect(fieldId('printed.taxInclusive')).toBe('f-printed-taxInclusive');
  });

  it('maps finding paths to the field that fixes them', () => {
    expect(targetOfFinding('lines[2].vat.rate')).toBe('lines[2].vatRate');
    expect(targetOfFinding('allowances[0].vat')).toBe('allowances[0].category');
    expect(targetOfFinding('totals.payable')).toBe('printed.payable');
    expect(targetOfFinding('totals.vat[0].exemptionReason')).toBe('exemptionText');
    expect(targetOfFinding('seller')).toBe('seller');
    expect(targetOfFinding('delivery.country')).toBeUndefined();
  });
});

describe('evaluate: dates', () => {
  const demo = DEMO_CASES[0] as DemoCase;
  const problemsOf = (change: Partial<ReviewForm>) =>
    evaluate({ ...formFromDemo(demo), ...change }, demo).problems;

  it('reads ISO dates from the DateInput', () => {
    expect(problemsOf({ issueDate: '2024-02-29' })).toEqual([]);
  });

  it('flags text that is no date, and an empty issue date as required', () => {
    expect(problemsOf({ issueDate: '29.02.2025' })).toEqual([
      { path: 'issueDate', problem: 'date' },
    ]);
    expect(problemsOf({ deliveryDate: 'morgen' })).toEqual([
      { path: 'deliveryDate', problem: 'date' },
    ]);
    expect(problemsOf({ issueDate: '' })).toEqual([{ path: 'issueDate', problem: 'required' }]);
  });

  it('leaves optional dates optional', () => {
    expect(problemsOf({ dueDate: '', deliveryDate: '' })).toEqual([]);
  });

  it('lets the draft schema reject an ISO date that does not exist', () => {
    expect(problemsOf({ issueDate: '2026-02-30' })).toEqual([
      { path: 'issueDate', problem: 'invalid' },
    ]);
  });
});
