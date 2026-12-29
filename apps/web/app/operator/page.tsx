import { DEMO_LIMITS } from '@durchschlag/core';
import { opsMetrics, queueHealth, sharedDb } from '@durchschlag/db';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getLocale } from 'next-intl/server';

import { currentCaller } from '../../lib/auth/context';
import { isOperator } from '../../lib/observability/operator';
import { OperatorView } from './operator-view';

// Only for the operator of the installation (OPERATOR_EMAILS). For everybody else, owners and demo visitors included,
// the page does not exist: 404 without a hint, and no database question is asked.

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function OperatorPage() {
  if (!isOperator(await currentCaller(), process.env)) notFound();
  const locale = (await getLocale()) === 'en' ? 'en' : 'de';
  const data = await sharedDb().withAnonymous(async (tx) => ({
    metrics: await opsMetrics(tx),
    queue: await queueHealth(tx),
  }));
  return <OperatorView {...data} maxSandboxes={DEMO_LIMITS.maxLive} locale={locale} />;
}
