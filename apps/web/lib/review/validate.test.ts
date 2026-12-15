import { describe, expect, it } from 'vitest';

import { DEMO_CASES } from './demo';
import { formFromDemo } from './model';
import {
  FAKE_KOSIT_REJECTION,
  resultOfBuildError,
  validateDraft,
  validatorFinding,
} from './validate';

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

  it('puts the first KoSIT rule on the stamp and lists only errors, in plain language', () => {
    // Texts as the KoSIT report writes them (EN 16931 schematron, CII).
    const result = resultOfBuildError({
      stage: 'kosit',
      reason: 'rejected',
      ruleIds: ['BR-CO-10', 'BR-S-08'],
      report: {
        accepted: false,
        scenario: 'EN16931 (CII)',
        raw: '',
        findings: [
          {
            id: 'BR-CO-10',
            level: 'error',
            text: '[BR-CO-10]-Sum of Invoice line net amount (BT-106) = Σ Invoice line net amount (BT-131).',
          },
          {
            id: 'BR-S-08',
            level: 'error',
            text: '[BR-S-08]-For each different value of VAT category rate (BT-119) where the VAT category code (BT-118) is "Standard rated", the VAT category taxable amount (BT-116) in a VAT breakdown (BG-23) shall equal the sum of Invoice line net amounts (BT-131) plus the sum of document level charge amounts (BT-99) minus the sum of document level allowance amounts (BT-92) where the VAT category code (BT-151, BT-102, BT-95) is "Standard rated" and the VAT rate (BT-152, BT-103, BT-96) equals the VAT category rate (BT-119).',
          },
          { id: 'BR-DE-21', level: 'warning', text: 'warning only' },
        ],
      },
    });
    expect(result).toEqual({
      status: 'rejected',
      ruleId: 'BR-CO-10',
      findings: [
        {
          ruleId: 'BR-CO-10',
          message: {
            de: 'Die Summe der Positionsbeträge (BT-106) stimmt nicht mit den einzelnen Positionen überein.',
            en: 'The sum of line net amounts (BT-106) does not match the lines.',
          },
          target: 'printed.lineTotal',
        },
        {
          ruleId: 'BR-S-08',
          message: {
            de: 'Die Bemessungsgrundlage einer Gruppe der Steuerkategorie Normalsatz (S) (BT-116) muss Positionen plus Zuschläge minus Nachlässe dieser Kategorie und dieses Satzes sein.',
            en: expect.stringContaining('The taxable amount of a group of VAT category') as string,
          },
        },
      ],
    });
  });

  it('keeps the words of a rule core does not know, as a technical note', () => {
    expect(
      validatorFinding(
        'PEPPOL-EN16931-R001',
        '[PEPPOL-EN16931-R001]-Business process MUST be provided.',
      ),
    ).toEqual({
      ruleId: 'PEPPOL-EN16931-R001',
      technical: '[PEPPOL-EN16931-R001]-Business process MUST be provided.',
    });
    // Schema errors carry a message id instead of a rule.
    expect(validatorFinding('val-xsd.1', 'cvc-complex-type.2.4.a: Invalid content')).toEqual({
      ruleId: 'val-xsd.1',
      technical: 'cvc-complex-type.2.4.a: Invalid content',
    });
  });

  it('runs the fake rejection through the same mapping', () => {
    const result = resultOfBuildError(FAKE_KOSIT_REJECTION);
    expect(result.status === 'rejected' && result.findings.map((f) => 'technical' in f)).toEqual([
      false,
      true,
    ]);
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
