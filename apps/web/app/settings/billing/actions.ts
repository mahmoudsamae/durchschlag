'use server';

import { appBaseUrl, BillingError, isLive, type BillingGateway } from '@durchschlag/billing';
import { PLANS } from '@durchschlag/core';
import {
  getStripeCustomer,
  getSubscription,
  linkStripeCustomer,
  recordBillingEvent,
} from '@durchschlag/db';
import { redirect } from 'next/navigation';
import { getLocale } from 'next-intl/server';

import { inTenant, type Member } from '../../../lib/auth/context';
import { log } from '../../../lib/observability/log';
import { requestId } from '../../../lib/observability/request';
import { freshOrRedirect, memberOrRedirect, type Notice } from '../../../lib/auth/guard';
import { currentPlan } from '../../../lib/billing/limits';
import { billingGateway } from '../../../lib/billing/server';

// Server actions of the billing page (ADR-0019): owner only, with a recent sign-in. Both only hand out a page of
// Stripe; what was bought or cancelled arrives through the webhook and the worker. Return addresses come from
// APP_BASE_URL, never from the request. Nothing from the form is used.

const BACK = '/settings/billing';
const done = (notice: Notice): never => redirect(`${BACK}?notice=${notice}`);
const locale = async () => ((await getLocale()) === 'en' ? 'en' : 'de');

type Outcome = { readonly url: string } | { readonly notice: Notice };

/** Runs `work` with Stripe. A failure becomes a notice; the log line carries a code or a class name, nothing else. */
async function withStripe(work: (stripe: BillingGateway) => Promise<Outcome>): Promise<Outcome> {
  const stripe = billingGateway();
  if (!stripe) return { notice: 'billing-off' };
  try {
    return await work(stripe);
  } catch (error) {
    const code =
      error instanceof BillingError ? error.code : error instanceof Error ? error.name : 'Error';
    log('error', 'billing failed', { trace_id: await requestId(), code });
    return { notice: code === 'missing_setup' ? 'billing-setup' : 'billing-failed' };
  }
}

/** The company's one Stripe customer, made on the first Checkout. */
async function customerOf(member: Member, stripe: BillingGateway): Promise<string> {
  const known = await inTenant(member, getStripeCustomer);
  if (known) return known;
  const created = await stripe.createCustomer({ tenantId: member.tenantId, email: member.email });
  return inTenant(member, (tx) => linkStripeCustomer(tx, created));
}

export async function startCheckoutAction(): Promise<void> {
  const member = await memberOrRedirect('billing.manage', BACK);
  await freshOrRedirect(member, BACK);
  const outcome = await withStripe(async (stripe) => {
    const lookupKey = PLANS.pro.lookupKey;
    if (lookupKey === null) return { notice: 'billing-off' };
    const stored = await inTenant(member, getSubscription);
    if (stored && isLive(stored.status)) return { notice: 'already-subscribed' };
    const customerId = await customerOf(member, stripe);
    // Our row can be behind (the webhook is still on its way): ask Stripe before selling a second subscription.
    const now = await stripe.snapshot(customerId);
    if (now?.subscriptions.some((s) => isLive(s.status))) return { notice: 'already-subscribed' };
    const base = appBaseUrl(process.env);
    const url = await stripe.createCheckout({
      tenantId: member.tenantId,
      customerId,
      lookupKey,
      successUrl: `${base}${BACK}?notice=checkout-done`,
      cancelUrl: `${base}${BACK}?notice=checkout-cancelled`,
      locale: await locale(),
    });
    await inTenant(member, async (tx) =>
      recordBillingEvent(tx, 'checkout_started', (await currentPlan(tx)).id),
    );
    return { url };
  });
  if ('notice' in outcome) return done(outcome.notice);
  redirect(outcome.url);
}

export async function openPortalAction(): Promise<void> {
  const member = await memberOrRedirect('billing.manage', BACK);
  await freshOrRedirect(member, BACK);
  const outcome = await withStripe(async (stripe) => {
    const customerId = await inTenant(member, getStripeCustomer);
    if (!customerId) return { notice: 'no-customer' };
    const url = await stripe.createPortal({
      customerId,
      returnUrl: `${appBaseUrl(process.env)}${BACK}`,
      locale: await locale(),
    });
    await inTenant(member, async (tx) =>
      recordBillingEvent(tx, 'portal_opened', (await currentPlan(tx)).id),
    );
    return { url };
  });
  if ('notice' in outcome) return done(outcome.notice);
  redirect(outcome.url);
}
