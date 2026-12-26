import { describe, expect, it } from 'vitest';

import { DEMO_CASES } from './demo';
import { evaluate, formFromDemo, type ReviewForm } from './model';

const demo = DEMO_CASES[0];
if (!demo) throw new Error('no demo case');
const base: ReviewForm = { ...formFromDemo(demo), issueDate: '2026-12-15', dueDate: '2027-01-14' };
const levels = (days: string, percent: string, days2 = '', percent2 = '') => [
  { days, percent },
  { days: days2, percent: percent2 },
];
const run = (change: Partial<ReviewForm>) => evaluate({ ...base, ...change }, demo);

describe('Skonto in the review form', () => {
  it('goes into the invoice with a German decimal, and leaves every total as it was', () => {
    const made = run({ skonto: levels('14', '2,5') });
    expect(made.invoice?.skonto).toEqual([{ days: 14, percent: '2.5' }]);
    expect(made.totals).toEqual(run({}).totals);
    expect(run({}).invoice).not.toHaveProperty('skonto');
  });

  it('asks for the missing half of a level and for the first level', () => {
    expect(run({ skonto: levels('14', '') }).problems).toEqual([
      { path: 'skonto[0].percent', problem: 'required' },
    ]);
    expect(run({ skonto: levels('', '', '14', '1') }).problems).toEqual([
      { path: 'skonto[0].days', problem: 'required' },
    ]);
  });

  it('reports the product rules on the field that fixes them', () => {
    const late = run({ skonto: levels('45', '2') }).findings.find(
      (f) => f.ruleId === 'DS-SKONTO-DAYS',
    );
    expect(late).toMatchObject({ severity: 'error', target: 'skonto[0].days' });
    const noDue = run({ dueDate: '', skonto: levels('14', '2') }).findings.map((f) => f.ruleId);
    expect(noDue).toContain('DS-SKONTO-DUE');
  });

  it('refuses "#" in the payment terms', () => {
    expect(run({ paymentTerms: '#SKONTO#' }).problems).toEqual([
      { path: 'paymentTerms', problem: 'invalid' },
    ]);
  });
});
