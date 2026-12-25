import { randomUUID } from 'node:crypto';

import Stripe from 'stripe';

import type { BillingGateway, CustomerSnapshot, RemoteSubscription } from './gateway.js';

// Test support: a Stripe that lives in memory, and signed webhook fixtures made with the SDK's own helper.

export const TEST_WEBHOOK_SECRET = 'whsec_test_only_not_a_secret';

export interface FakeStripe extends BillingGateway {
  /** What Stripe would know about each customer; tests change it. */
  readonly customers: Map<
    string,
    { tenantId: string | null; deleted: boolean; subscriptions: RemoteSubscription[] }
  >;
  readonly calls: { readonly name: string; readonly input: unknown }[];
  /** While set, every call throws it. */
  failWith: Error | null;
}

export function createFakeStripe(): FakeStripe {
  const customers: FakeStripe['customers'] = new Map();
  const calls: { name: string; input: unknown }[] = [];
  const fake: FakeStripe = {
    customers,
    calls,
    failWith: null,
    snapshot(customerId) {
      return run('snapshot', customerId, (): CustomerSnapshot | null => {
        const c = customers.get(customerId);
        return c ? { customerId, ...c, subscriptions: [...c.subscriptions] } : null;
      });
    },
    createCustomer(input) {
      return run('createCustomer', input, () => {
        const id = `cus_${randomUUID().replaceAll('-', '')}`;
        customers.set(id, { tenantId: input.tenantId, deleted: false, subscriptions: [] });
        return id;
      });
    },
    createCheckout(input) {
      return run('createCheckout', input, () => 'https://checkout.stripe.test/session');
    },
    createPortal(input) {
      return run('createPortal', input, () => 'https://portal.stripe.test/session');
    },
  };
  function run<T>(name: string, input: unknown, fn: () => T): Promise<T> {
    calls.push({ name, input });
    return fake.failWith ? Promise.reject(fake.failWith) : Promise.resolve(fn());
  }
  return fake;
}

export const fakeSubscription = (
  over: Partial<RemoteSubscription> & Pick<RemoteSubscription, 'tenantId'>,
): RemoteSubscription => ({
  id: `sub_${randomUUID().replaceAll('-', '')}`,
  status: 'active',
  lookupKey: 'durchschlag_pro_monthly_v1',
  created: new Date(),
  currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
  cancelAt: null,
  ...over,
});

export interface SignedEvent {
  readonly id: string;
  readonly body: string;
  readonly signature: string;
}

/** A webhook request as Stripe would send it, signed with `secret`. */
export function signedEvent(
  input: {
    readonly type: string;
    readonly customer?: string | null;
    readonly id?: string;
    readonly livemode?: boolean;
    readonly object?: Record<string, unknown>;
  },
  options: { readonly secret?: string; readonly timestamp?: number } = {},
): SignedEvent {
  const id = input.id ?? `evt_${randomUUID().replaceAll('-', '')}`;
  const body = JSON.stringify({
    id,
    object: 'event',
    type: input.type,
    created: Math.floor(Date.now() / 1000),
    livemode: input.livemode ?? false,
    data: { object: { ...input.object, customer: input.customer ?? null } },
  });
  const signature = Stripe.webhooks.generateTestHeaderString({
    payload: body,
    secret: options.secret ?? TEST_WEBHOOK_SECRET,
    ...(options.timestamp === undefined ? {} : { timestamp: options.timestamp }),
  });
  return { id, body, signature };
}
