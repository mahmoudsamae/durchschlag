import { describe, expect, it } from 'vitest';

import { cents } from './money.js';
import {
  addDays,
  checkSkonto,
  skontoAmount,
  skontoLine,
  skontoSentence,
  SkontoSchema,
} from './skonto.js';

const NBSP = String.fromCharCode(0xa0);

describe('the Skonto date', () => {
  it.each([
    ['2026-12-15', 14, '2026-12-29'],
    ['2026-12-25', 14, '2027-01-08'],
    ['2027-02-20', 10, '2027-03-02'],
    ['2028-02-20', 10, '2028-03-01'],
    ['2026-03-28', 2, '2026-03-30'],
    ['2026-10-24', 2, '2026-10-26'],
  ])('%s plus %i days is %s', (from, days, to) => {
    expect(addDays(from, days)).toBe(to);
  });
});

describe('the Skonto amount (integer cents, ties away from zero)', () => {
  it.each([
    [36_200, '2', 724],
    [25, '2', 1],
    [24, '2', 0],
    [75, '2', 2],
    [10_001, '2.25', 225],
    [1_000, '0.05', 1],
    [999, '0.05', 0],
    [99_999_999_99, '99.99', 9_998_999_999],
  ])('%i cents at %s %% is %i cents', (payable, percent, expected) => {
    expect(skontoAmount(cents(payable), percent)).toBe(expected);
  });
});

describe('the BT-20 entry and the sentence', () => {
  it('writes two decimals with a dot, and German text with date and amount', () => {
    expect(skontoLine({ days: 14, percent: '2' })).toBe('#SKONTO#TAGE=14#PROZENT=2.00#');
    expect(skontoLine({ days: 7, percent: '2.5' })).toBe('#SKONTO#TAGE=7#PROZENT=2.50#');
    expect(skontoLine({ days: 7, percent: '0.05' })).toBe('#SKONTO#TAGE=7#PROZENT=0.05#');
    expect(skontoSentence({ days: 14, percent: '2' }, '2026-12-15', cents(36_200))).toBe(
      `Bei Zahlung bis zum 29.12.2026 gewähren wir 2${NBSP}% Skonto (7,24${NBSP}€).`,
    );
    expect(skontoSentence({ days: 14, percent: '2.50' }, '2026-12-15', cents(10_000))).toContain(
      `2,5${NBSP}% Skonto (2,50${NBSP}€)`,
    );
    expect(skontoSentence({ days: 14, percent: '10' }, '2026-12-15', cents(10_000))).toContain(
      `10${NBSP}%`,
    );
  });
});

describe('the contract', () => {
  it.each(['0', '100', '2.125', '-1', '2,5', ''])('refuses the percentage "%s"', (percent) => {
    expect(SkontoSchema.safeParse([{ days: 14, percent }]).success).toBe(false);
  });

  it('refuses a third level and days outside 1 to 365', () => {
    const level = { days: 14, percent: '2' };
    expect(SkontoSchema.safeParse([level, level, level]).success).toBe(false);
    for (const days of [0, 366, 1.5]) {
      expect(SkontoSchema.safeParse([{ days, percent: '2' }]).success).toBe(false);
    }
  });
});

describe('the product rules', () => {
  const base = {
    documentType: '380',
    issueDate: '2026-12-15',
    dueDate: '2027-01-14',
    payable: cents(36_200),
  };
  const ids = (change: Partial<Parameters<typeof checkSkonto>[0]>) =>
    checkSkonto({ ...base, skonto: [{ days: 14, percent: '2' }], ...change }).map((f) => f.ruleId);

  it('accepts one and two sensible levels, and says nothing without Skonto', () => {
    expect(ids({})).toEqual([]);
    expect(
      ids({
        skonto: [
          { days: 7, percent: '3' },
          { days: 14, percent: '2' },
        ],
      }),
    ).toEqual([]);
    expect(ids({ skonto: [], dueDate: undefined, documentType: '381' })).toEqual([]);
  });

  it('names what is wrong', () => {
    expect(ids({ dueDate: undefined })).toEqual(['DS-SKONTO-DUE']);
    expect(ids({ dueDate: '2026-12-20' })).toEqual(['DS-SKONTO-DAYS']);
    expect(ids({ documentType: '381' })).toEqual(['DS-SKONTO-381']);
    expect(ids({ payable: cents(0) })).toEqual(['DS-SKONTO-PAYABLE']);
    expect(
      ids({
        skonto: [
          { days: 14, percent: '2' },
          { days: 14, percent: '1' },
        ],
      }),
    ).toEqual(['DS-SKONTO-ORDER']);
    expect(
      ids({
        skonto: [
          { days: 7, percent: '2' },
          { days: 14, percent: '2' },
        ],
      }),
    ).toEqual(['DS-SKONTO-ORDER']);
  });
});
