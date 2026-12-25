import { planOfLookupKey, type SubscriptionStatus } from '@durchschlag/core';

// What the apps need from Stripe, as two small ports: the web app sells (BillingGateway), the worker reads
// (SubscriptionReader). Tests use the fake of ./testing; CI never talks to Stripe.

export type BillingLocale = 'de' | 'en';

export interface RemoteSubscription {
  readonly id: string;
  /** `metadata.tenant_id`, written by our Checkout. */
  readonly tenantId: string | null;
  readonly status: SubscriptionStatus;
  readonly lookupKey: string | null;
  readonly created: Date;
  readonly currentPeriodEnd: Date | null;
  /** When it ends because somebody cancelled it, or null. */
  readonly cancelAt: Date | null;
}

export interface CustomerSnapshot {
  readonly customerId: string;
  /** `metadata.tenant_id` of the customer; null when it is missing. */
  readonly tenantId: string | null;
  readonly deleted: boolean;
  readonly subscriptions: readonly RemoteSubscription[];
}

export interface SubscriptionReader {
  /** The customer and ALL its subscriptions as Stripe has them now, or null for an unknown customer. */
  snapshot(customerId: string): Promise<CustomerSnapshot | null>;
}

export interface BillingGateway extends SubscriptionReader {
  createCustomer(input: { readonly tenantId: string; readonly email: string }): Promise<string>;
  /** The Checkout page to send the browser to. */
  createCheckout(input: {
    readonly tenantId: string;
    readonly customerId: string;
    readonly lookupKey: string;
    readonly successUrl: string;
    readonly cancelUrl: string;
    readonly locale: BillingLocale;
  }): Promise<string>;
  /** The Customer Portal page to send the browser to. */
  createPortal(input: {
    readonly customerId: string;
    readonly returnUrl: string;
    readonly locale: BillingLocale;
  }): Promise<string>;
}

/** A failure with a code that is safe to log. `missing_setup`: the setup script has not run for this account. */
export class BillingError extends Error {
  override name = 'BillingError';
  constructor(readonly code: 'missing_setup' | 'unknown_status' | 'no_url') {
    super(code);
  }
}

const RANK: Readonly<Record<SubscriptionStatus, number>> = {
  active: 0,
  trialing: 0,
  past_due: 1,
  unpaid: 2,
  paused: 2,
  incomplete: 3,
  canceled: 4,
  incomplete_expired: 4,
};

/** A subscription that is neither over nor never started: the customer manages it instead of buying another one. */
export const isLive = (status: SubscriptionStatus): boolean => RANK[status] <= 2;

/**
 * The one subscription that counts: a paid one before a dead one, then the newest. So a late `deleted` event of an old
 * subscription can never hide the new one, in whatever order events arrive.
 */
export function currentSubscription(
  subscriptions: readonly RemoteSubscription[],
): RemoteSubscription | null {
  const sorted = [...subscriptions].sort(
    (a, b) =>
      RANK[a.status] - RANK[b.status] ||
      Number(planOfLookupKey(a.lookupKey) === 'free') -
        Number(planOfLookupKey(b.lookupKey) === 'free') ||
      b.created.getTime() - a.created.getTime() ||
      (a.id < b.id ? -1 : 1),
  );
  return sorted[0] ?? null;
}
