import { PLANS } from '@durchschlag/core';
import type Stripe from 'stripe';

import { withRetry, type RetryOptions } from './retry.js';
import { findPortalConfiguration, PORTAL_MARK } from './stripe.js';

// Creates what the app sells, in the test account: product, price (found again by its lookup_key) and the Customer
// Portal configuration. Idempotent: a second run finds everything and changes nothing but the portal settings.

export const PRODUCT_ID = 'durchschlag_pro';

export interface SetupReport {
  readonly product: 'created' | 'exists';
  readonly price: 'created' | 'exists';
  readonly portal: 'created' | 'updated';
}

export async function setupStripe(stripe: Stripe, retry?: RetryOptions): Promise<SetupReport> {
  const call = <T>(fn: () => Promise<T>): Promise<T> => withRetry(fn, retry);
  const pro = PLANS.pro;
  const lookupKey = pro.lookupKey;
  if (lookupKey === null) throw new Error('the plan Pro has no lookup key');

  let product: SetupReport['product'] = 'exists';
  try {
    await call(() => stripe.products.retrieve(PRODUCT_ID));
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode !== 404) throw error;
    await call(() =>
      stripe.products.create(
        { id: PRODUCT_ID, name: 'Durchschlag Pro (Test)', metadata: { app: PORTAL_MARK } },
        { idempotencyKey: `setup-product-${PRODUCT_ID}` },
      ),
    );
    product = 'created';
  }

  let price: SetupReport['price'] = 'exists';
  const found = (
    await call(() => stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 }))
  ).data[0];
  if (!found) {
    await call(() =>
      stripe.prices.create(
        {
          product: PRODUCT_ID,
          currency: 'eur',
          unit_amount: pro.priceCents,
          recurring: { interval: 'month' },
          lookup_key: lookupKey,
        },
        { idempotencyKey: `setup-price-${lookupKey}` },
      ),
    );
    price = 'created';
  } else if (
    found.unit_amount !== pro.priceCents ||
    found.currency !== 'eur' ||
    found.recurring?.interval !== 'month'
  ) {
    throw new Error(
      `the price ${lookupKey} exists with other values: Stripe prices never change, use a new lookup key`,
    );
  }

  const features = {
    subscription_cancel: { enabled: true, mode: 'at_period_end' as const },
    payment_method_update: { enabled: true },
    invoice_history: { enabled: true },
  };
  const existing = await findPortalConfiguration(stripe, call);
  if (existing) {
    await call(() => stripe.billingPortal.configurations.update(existing.id, { features }));
    return { product, price, portal: 'updated' };
  }
  await call(() =>
    stripe.billingPortal.configurations.create(
      { features, metadata: { app: PORTAL_MARK } },
      { idempotencyKey: `setup-portal-${PORTAL_MARK}` },
    ),
  );
  return { product, price, portal: 'created' };
}
