import { createHash, randomUUID } from 'node:crypto';

import { SUBSCRIPTION_STATUSES, type SubscriptionStatus } from '@durchschlag/core';
import Stripe from 'stripe';

import { BillingError, type BillingGateway, type RemoteSubscription } from './gateway.js';
import { withRetry, type RetryOptions } from './retry.js';

export interface StripeOptions {
  readonly retry?: RetryOptions;
  /** Tests put a scripted transport here. */
  readonly fetch?: typeof fetch;
}

/** The SDK with its own retries and telemetry switched off (see retry.ts). */
export function createStripe(testKey: string, options: StripeOptions = {}): Stripe {
  return new Stripe(testKey, {
    maxNetworkRetries: 0,
    telemetry: false,
    timeout: 10_000,
    ...(options.fetch ? { httpClient: Stripe.createFetchHttpClient(options.fetch) } : {}),
  });
}

/** Marks the Customer Portal configuration that the setup script made. */
export const PORTAL_MARK = 'durchschlag';

const fromSeconds = (s: number | null | undefined): Date | null =>
  s === null || s === undefined ? null : new Date(s * 1000);

function statusOf(value: string): SubscriptionStatus {
  const known = SUBSCRIPTION_STATUSES.find((s) => s === value);
  if (!known) throw new BillingError('unknown_status');
  return known;
}

function toRemote(s: Stripe.Subscription): RemoteSubscription {
  // We sell one price per subscription. The billing period belongs to the item, not to the subscription.
  const item = s.items.data[0];
  const currentPeriodEnd = fromSeconds(item?.current_period_end);
  return {
    id: s.id,
    tenantId: s.metadata['tenant_id'] ?? null,
    status: statusOf(s.status),
    lookupKey: item?.price.lookup_key ?? null,
    created: new Date(s.created * 1000),
    currentPeriodEnd,
    cancelAt: fromSeconds(s.cancel_at) ?? (s.cancel_at_period_end ? currentPeriodEnd : null),
  };
}

export async function findPortalConfiguration(
  stripe: Stripe,
  call: <T>(fn: () => Promise<T>) => Promise<T>,
): Promise<Stripe.BillingPortal.Configuration | undefined> {
  const page = await call(() =>
    stripe.billingPortal.configurations.list({ active: true, limit: 100 }),
  );
  return page.data.find((c) => c.metadata?.['app'] === PORTAL_MARK);
}

export function createStripeGateway(testKey: string, options: StripeOptions = {}): BillingGateway {
  const stripe = createStripe(testKey, options);
  const call = <T>(fn: () => Promise<T>): Promise<T> => withRetry(fn, options.retry);

  return {
    async snapshot(customerId) {
      let customer: Stripe.Customer | Stripe.DeletedCustomer;
      try {
        customer = await call(() => stripe.customers.retrieve(customerId));
      } catch (error) {
        if ((error as { statusCode?: number }).statusCode === 404) return null;
        throw error;
      }
      if (customer.deleted) return { customerId, tenantId: null, deleted: true, subscriptions: [] };
      const tenantId = customer.metadata['tenant_id'] ?? null;
      const page = await call(() =>
        stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 }),
      );
      return { customerId, tenantId, deleted: false, subscriptions: page.data.map(toRemote) };
    },

    async createCustomer({ tenantId, email }) {
      // The same click twice is the same customer. The address is part of the key: Stripe refuses a key that comes
      // back with other parameters.
      const mark = createHash('sha256').update(email).digest('hex').slice(0, 16);
      const customer = await call(() =>
        stripe.customers.create(
          { email, metadata: { tenant_id: tenantId } },
          { idempotencyKey: `customer-${tenantId}-${mark}` },
        ),
      );
      return customer.id;
    },

    async createCheckout(input) {
      const prices = await call(() =>
        stripe.prices.list({ lookup_keys: [input.lookupKey], active: true, limit: 1 }),
      );
      const price = prices.data[0];
      if (!price) throw new BillingError('missing_setup');
      const idempotencyKey = randomUUID();
      const session = await call(() =>
        stripe.checkout.sessions.create(
          {
            mode: 'subscription',
            customer: input.customerId,
            client_reference_id: input.tenantId,
            metadata: { tenant_id: input.tenantId },
            subscription_data: { metadata: { tenant_id: input.tenantId } },
            line_items: [{ price: price.id, quantity: 1 }],
            success_url: input.successUrl,
            cancel_url: input.cancelUrl,
            locale: input.locale,
          },
          { idempotencyKey },
        ),
      );
      if (!session.url) throw new BillingError('no_url');
      return session.url;
    },

    async createPortal(input) {
      const configuration = await findPortalConfiguration(stripe, call);
      if (!configuration) throw new BillingError('missing_setup');
      const idempotencyKey = randomUUID();
      const session = await call(() =>
        stripe.billingPortal.sessions.create(
          {
            customer: input.customerId,
            configuration: configuration.id,
            return_url: input.returnUrl,
            locale: input.locale,
          },
          { idempotencyKey },
        ),
      );
      return session.url;
    },
  };
}
