// Plans and entitlements (ADR-0019). A plan belongs to a company (tenant), never to a user. The numbers live here and
// nowhere else: the server checks them at the action, the page shows them, the setup script creates the Stripe price.
//
// Not a plan value, on purpose: reading, downloading and exporting finalized invoices. German retention rules (GoBD)
// make that a duty of the company, so no plan, payment state or cancellation may block it. `exports` is therefore the
// literal type `true`: a plan that says otherwise does not compile, and a test repeats it.

export const PLAN_IDS = ['free', 'pro'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export interface Plan {
  readonly id: PlanId;
  /** Finalized invoices (380) per calendar month in Germany. Corrections (381) never count: a Storno is a duty. */
  readonly invoicesPerMonth: number;
  /** Members of every role plus open invitations. */
  readonly seats: number;
  /** AI budget per UTC month in micro-euros; the operator's own cap can only lower it. */
  readonly aiBudgetMicros: number;
  readonly exports: true;
  /** Integer cents per month. */
  readonly priceCents: number;
  /** Stripe `lookup_key` of the price; null = nothing to buy. A new price gets a new key: Stripe prices are immutable. */
  readonly lookupKey: string | null;
}

export const PLANS: Readonly<Record<PlanId, Plan>> = {
  free: {
    id: 'free',
    invoicesPerMonth: 5,
    seats: 3,
    aiBudgetMicros: 200_000,
    exports: true,
    priceCents: 0,
    lookupKey: null,
  },
  pro: {
    id: 'pro',
    invoicesPerMonth: 200,
    seats: 10,
    aiBudgetMicros: 1_000_000,
    exports: true,
    priceCents: 900,
    lookupKey: 'durchschlag_pro_monthly_v1',
  },
};

/** What a Stripe subscription can be. A database constraint repeats the list (a test compares both). */
export const SUBSCRIPTION_STATUSES = [
  'active',
  'trialing',
  'past_due',
  'canceled',
  'unpaid',
  'incomplete',
  'incomplete_expired',
  'paused',
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** A failed payment keeps the paid plan for this many days, counted from when we first saw `past_due`. */
export const GRACE_DAYS = 7;

export interface SubscriptionState {
  readonly plan: PlanId;
  readonly status: SubscriptionStatus;
  readonly pastDueSince: Date | null;
}

/** When the grace period of a `past_due` subscription ends, or null when there is none. */
export function graceEndsAt(state: SubscriptionState | null): Date | null {
  if (state?.status !== 'past_due' || state.pastDueSince === null) return null;
  return new Date(state.pastDueSince.getTime() + GRACE_DAYS * 86_400_000);
}

/** The plan whose limits apply now. No subscription, or one that is not (or no longer) paid: Free. */
export function effectivePlan(state: SubscriptionState | null, now: Date): Plan {
  if (state === null) return PLANS.free;
  if (state.status === 'active' || state.status === 'trialing') return PLANS[state.plan];
  const grace = graceEndsAt(state);
  return grace !== null && now.getTime() < grace.getTime() ? PLANS[state.plan] : PLANS.free;
}

/** The plan of a Stripe price. An unknown price buys nothing. */
export function planOfLookupKey(lookupKey: string | null | undefined): PlanId {
  if (!lookupKey) return 'free';
  return PLAN_IDS.find((id) => PLANS[id].lookupKey === lookupKey) ?? 'free';
}
