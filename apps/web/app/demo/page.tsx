import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { currentCaller } from '../../lib/auth/context';
import { TURNSTILE_ACTION, turnstileConfig } from '../../lib/demo/turnstile';
import { DemoView } from './demo-view';

// The start of the public demo (ADR-0006): one temporary company per visitor.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('demo');
  return { title: t('metaTitle') };
}

export default async function DemoPage() {
  const caller = await currentCaller();
  return (
    <DemoView
      visitor={caller === null ? 'none' : caller.kind}
      siteKey={turnstileConfig().siteKey}
      action={TURNSTILE_ACTION}
    />
  );
}
