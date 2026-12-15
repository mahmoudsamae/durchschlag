import { describe, expect, it } from 'vitest';

import { DEMO_CASES } from './demo';
import { formFromDemo } from './model';
import { resultOfBuildError, validateDraft } from './validate';

const demo = DEMO_CASES[0];
if (!demo) throw new Error('no demo');

describe('validateDraft without services', () => {
  it('rejects a broken printed sum with our own rule before any service is called', async () => {
    const form = formFromDemo(demo);
    const broken = { ...form, printed: { ...form.printed, taxInclusive: 99_900 } };
    // No fake outcome and no services in unit tests: reaching the pipeline would answer "unavailable".
    const result = await validateDraft(demo.id, broken);
    expect(result.status).toBe('rejected');
    if (result.status !== 'rejected') return;
    expect(result.ruleId).toBe('BR-CO-15');
    expect(result.findings[0]?.target).toBe('printed.taxInclusive');
  });

  it('answers the fake outcomes only after our own checks passed', async () => {
    const form = formFromDemo(demo);
    expect(await validateDraft(demo.id, form, 'pass')).toEqual({ status: 'passed' });
    expect(await validateDraft(demo.id, form, 'down')).toEqual({ status: 'unavailable' });
    const rejected = await validateDraft(demo.id, form, 'reject');
    expect(rejected.status === 'rejected' && rejected.ruleId).toBe('BR-CO-10');
  });

  it('is incomplete, not rejected, when the form cannot be read', async () => {
    const form = formFromDemo(demo);
    expect(await validateDraft(demo.id, { ...form, issueDate: '' }, 'pass')).toEqual({
      status: 'incomplete',
    });
    expect(await validateDraft('nope', form, 'pass')).toEqual({ status: 'incomplete' });
  });
});

describe('resultOfBuildError', () => {
  it('never turns an unreachable service into a rejection', () => {
    for (const stage of ['kosit', 'gotenberg', 'mustang'] as const) {
      expect(resultOfBuildError({ stage, reason: 'unavailable', ruleIds: [] } as never)).toEqual({
        status: 'unavailable',
      });
    }
  });

  it('puts the first KoSIT rule on the stamp and lists only errors', () => {
    const result = resultOfBuildError({
      stage: 'kosit',
      reason: 'rejected',
      ruleIds: ['BR-CO-10', 'BR-S-08'],
      report: {
        accepted: false,
        findings: [
          { id: 'BR-CO-10', level: 'error', text: '[BR-CO-10] sum' },
          { id: 'BR-S-08', level: 'error', text: '[BR-S-08] vat' },
          { id: 'BR-DE-21', level: 'warning', text: 'warning only' },
        ],
      },
    } as never);
    expect(result).toEqual({
      status: 'rejected',
      ruleId: 'BR-CO-10',
      findings: [
        { ruleId: 'BR-CO-10', message: '[BR-CO-10] sum' },
        { ruleId: 'BR-S-08', message: '[BR-S-08] vat' },
      ],
    });
  });

  it('labels stages without rule ids', () => {
    expect(
      resultOfBuildError({ stage: 'gotenberg', reason: 'residual', ruleIds: [] } as never),
    ).toEqual({ status: 'rejected', ruleId: 'PDF/A-3', findings: [] });
    expect(
      resultOfBuildError({ stage: 'kosit', reason: 'wrong-scenario', ruleIds: [] } as never),
    ).toEqual({ status: 'rejected', ruleId: 'KOSIT', findings: [] });
  });
});
