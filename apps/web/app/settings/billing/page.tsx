import { isLive } from '@durchschlag/billing';
import { can, DEMO_LIMITS, effectivePlan, graceEndsAt } from '@durchschlag/core';
import {
  demoSandbox,
  finalizedThisMonth,
  getStripeCustomer,
  getSubscription,
  monthUsage,
  seatsUsed,
} from '@durchschlag/db';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { inTenant, requireMember } from '../../../lib/auth/context';
import { parseNotice } from '../../../lib/auth/guard';
import { billingGateway } from '../../../lib/billing/server';
import { openPortalAction, startCheckoutAction } from './actions';
import { BillingView } from './billing-view';

// Plan and usage of the session's company (ADR-0019). Owners and members read it, owners buy and manage. What it shows
// comes from our database; the page never asks Stripe.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.billing');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const member = await requireMember('billing.read');
  const data = await inTenant(member, async (tx) => {
    const ai = await monthUsage(tx);
    return {
      subscription: await getSubscription(tx),
      hasCustomer: (await getStripeCustomer(tx)) !== null,
      invoices: await finalizedThisMonth(tx),
      seats: await seatsUsed(tx),
      demo: await demoSandbox(tx),
      aiMicros: ai.reservedMicros + ai.spentMicros,
    };
  });
  const plan = effectivePlan(data.subscription, new Date());
  return (
    <BillingView
      notice={parseNotice((await searchParams)['notice'])}
      plan={plan.id}
      subscription={
        data.subscription
          ? { ...data.subscription, graceEndsAt: graceEndsAt(data.subscription) }
          : null
      }
      usage={{
        invoices: data.invoices,
        seats: data.seats,
        aiMicros: data.aiMicros,
        aiCapMicros: plan.aiBudgetMicros,
      }}
      canManage={can(member.role, 'billing.manage')}
      available={billingGateway() !== undefined}
      hasCustomer={data.hasCustomer}
      live={data.subscription !== null && isLive(data.subscription.status)}
      demo={data.demo && { invoices: data.demo.ownInvoices, limit: DEMO_LIMITS.finalizedInvoices }}
      actions={{ checkout: startCheckoutAction, portal: openPortalAction }}
      locale={(await getLocale()) === 'en' ? 'en' : 'de'}
    />
  );
}
