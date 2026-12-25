import { describe, expect, it } from 'vitest';

import {
  effectivePlan,
  GRACE_DAYS,
  graceEndsAt,
  PLAN_IDS,
  planOfLookupKey,
  PLANS,
  SUBSCRIPTION_STATUSES,
  type SubscriptionStatus,
} from './index.js';

const NOW = new Date('2026-12-23T12:00:00Z');
const daysAgo = (n: number, ms = 0) => new Date(NOW.getTime() - n * 86_400_000 + ms);

describe('plans', () => {
  it('has the documented values (ADR-0019)', () => {
    expect(PLANS.free).toMatchObject({ invoicesPerMonth: 5, seats: 3, aiBudgetMicros: 200_000 });
    expect(PLANS.pro).toMatchObject({
      invoicesPerMonth: 200,
      seats: 10,
      aiBudgetMicros: 1_000_000,
      priceCents: 900,
    });
  });

  it('no plan may switch exports off: finalized invoices stay exportable (GoBD)', () => {
    for (const id of PLAN_IDS) expect(PLANS[id].exports, id).toBe(true);
  });

  it('keeps every amount an integer', () => {
    for (const id of PLAN_IDS)
      for (const n of [PLANS[id].priceCents, PLANS[id].aiBudgetMicros, PLANS[id].seats])
        expect(Number.isSafeInteger(n)).toBe(true);
  });

  it('maps only the known price to Pro', () => {
    expect(planOfLookupKey(PLANS.pro.lookupKey)).toBe('pro');
    for (const other of [null, undefined, '', 'someone_elses_price'])
      expect(planOfLookupKey(other)).toBe('free');
  });
});

describe('effectivePlan', () => {
  it('is Free without a subscription', () => {
    expect(effectivePlan(null, NOW).id).toBe('free');
  });

  const EXPECTED: Record<SubscriptionStatus, 'free' | 'pro'> = {
    active: 'pro',
    trialing: 'pro',
    past_due: 'pro', // inside the grace period, see below
    canceled: 'free',
    unpaid: 'free',
    incomplete: 'free',
    incomplete_expired: 'free',
    paused: 'free',
  };
  it.each(SUBSCRIPTION_STATUSES)('%s', (status) => {
    const pastDueSince = status === 'past_due' ? daysAgo(1) : null;
    expect(effectivePlan({ plan: 'pro', status, pastDueSince }, NOW).id).toBe(EXPECTED[status]);
  });

  it('ends the grace period exactly after GRACE_DAYS', () => {
    const at = (pastDueSince: Date | null) =>
      effectivePlan({ plan: 'pro', status: 'past_due', pastDueSince }, NOW).id;
    expect(at(daysAgo(GRACE_DAYS, 1))).toBe('pro');
    expect(at(daysAgo(GRACE_DAYS))).toBe('free');
    expect(at(null)).toBe('free'); // no start known: fail closed
  });

  it('has a grace end only while past due', () => {
    expect(
      graceEndsAt({ plan: 'pro', status: 'past_due', pastDueSince: daysAgo(2) })?.getTime(),
    ).toBe(NOW.getTime() + 5 * 86_400_000);
    expect(graceEndsAt({ plan: 'pro', status: 'active', pastDueSince: null })).toBeNull();
  });

  it('an active subscription to an unknown price is Free', () => {
    expect(effectivePlan({ plan: 'free', status: 'active', pastDueSince: null }, NOW).id).toBe(
      'free',
    );
  });
});
