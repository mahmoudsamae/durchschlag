import { describe, expect, it } from 'vitest';

import { groupActivity, processingTime } from '../app/activity';
import { onboardingOpen } from '../app/onboarding-card';

const M = 60_000;
const event = (seq: number, action: string, atMs: number) => ({ seq, action, atMs });

describe('recent events', () => {
  it('of one minute form one group, equal ones share a line, and the time is a real one', () => {
    const groups = groupActivity(
      [
        event(9, 'invoice.finalized', 10 * M + 59_000),
        event(8, 'validation.passed', 10 * M + 30_000),
        event(7, 'invoice.finalized', 10 * M),
        event(6, 'invoice.finalized', 10 * M - 1),
      ],
      12,
    );
    expect(groups).toEqual([
      {
        key: 9,
        atMs: 10 * M + 59_000,
        items: [
          { action: 'invoice.finalized', count: 2 },
          { action: 'validation.passed', count: 1 },
        ],
      },
      { key: 6, atMs: 10 * M - 1, items: [{ action: 'invoice.finalized', count: 1 }] },
    ]);
  });

  it('stops at the limit without an empty group, and nothing gives nothing', () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      event(30 - i, `a.${String(i)}`, (30 - i) * M),
    );
    const groups = groupActivity(many, 12);
    expect(groups).toHaveLength(12);
    expect(groups.every((g) => g.items.length === 1)).toBe(true);
    expect(groupActivity([], 12)).toEqual([]);
  });
});

describe('the processing time', () => {
  it('waits for five invoices and never says "0 minutes"', () => {
    expect(processingTime(0, null)).toEqual({ kind: 'too-few', missing: 5 });
    expect(processingTime(4, 90_000)).toEqual({ kind: 'too-few', missing: 1 });
    expect(processingTime(5, 0)).toEqual({ kind: 'under-a-minute' });
    expect(processingTime(5, 59_999)).toEqual({ kind: 'under-a-minute' });
    expect(processingTime(5, 60_000)).toEqual({ kind: 'minutes', minutes: 1 });
    expect(processingTime(9, 14.4 * M)).toEqual({ kind: 'minutes', minutes: 14 });
  });
});

describe('the checklist', () => {
  const all = {
    masterData: true,
    numbers: true,
    customer: true,
    finalized: true,
    team: false,
    dismissed: false,
  };
  it('is gone when the required steps are done (the team is optional) or when it was dismissed', () => {
    expect(onboardingOpen(all)).toBe(false);
    for (const item of ['masterData', 'numbers', 'customer', 'finalized'] as const)
      expect(onboardingOpen({ ...all, [item]: false }), item).toBe(true);
    expect(onboardingOpen({ ...all, finalized: false, dismissed: true })).toBe(false);
  });
});
