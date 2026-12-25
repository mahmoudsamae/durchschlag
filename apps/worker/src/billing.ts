import {
  BillingError,
  currentSubscription,
  isLive,
  type SubscriptionReader,
} from '@durchschlag/billing';
import { planOfLookupKey } from '@durchschlag/core';
import { applySubscription, beginBillingSync, getSubscription } from '@durchschlag/db';

import { JobError, type JobHandler } from './handlers.js';

// Job `billing_sync` (ADR-0019): something happened to the Stripe customer of this company, so ask Stripe what is true
// now. The event itself is not read: every event leads to the same question, and the answer always is the whole
// current state, so events may arrive late, twice or in the wrong order.
//
// The question is timed by the database clock BEFORE Stripe is asked; apply_subscription drops an answer that is older
// than the stored one. No transaction is open while Stripe is asked.

export function createBillingSyncHandler(reader: SubscriptionReader | undefined): JobHandler {
  return async (job) => {
    if (!reader) throw new JobError('stripe_key_missing');
    const { customerId, askedAt, stored } = await job.withJob(async (tx) => ({
      ...(await beginBillingSync(tx)),
      stored: await getSubscription(tx),
    }));
    if (customerId === null) throw new JobError('customer_missing', false);

    let snapshot;
    try {
      snapshot = await reader.snapshot(customerId);
    } catch (error) {
      throw error instanceof BillingError ? new JobError(`stripe_${error.code}`) : error;
    }
    // Not known at all: more likely the key of another Stripe account than a lost customer. Change nothing.
    if (snapshot === null) throw new JobError('stripe_customer_unknown');
    // Somebody else's customer: nothing of it is applied to this company.
    if (!snapshot.deleted && snapshot.tenantId !== job.tenantId)
      throw new JobError('tenant_mismatch', false);

    const current = currentSubscription(
      snapshot.subscriptions.filter((s) => s.tenantId === job.tenantId),
    );
    if (current) {
      await job.withJob((tx) =>
        applySubscription(tx, {
          customerId,
          askedAt,
          subscriptionId: current.id,
          plan: planOfLookupKey(current.lookupKey),
          status: current.status,
          currentPeriodEnd: current.currentPeriodEnd,
          cancelAt: current.cancelAt,
        }),
      );
    } else if (stored && isLive(stored.status)) {
      // The customer was deleted in Stripe, and every subscription with it.
      await job.withJob((tx) =>
        applySubscription(tx, {
          customerId,
          askedAt,
          subscriptionId: stored.subscriptionId,
          plan: stored.plan,
          status: 'canceled',
          currentPeriodEnd: stored.currentPeriodEnd,
          cancelAt: null,
        }),
      );
    }
  };
}
