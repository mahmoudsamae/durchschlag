import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { currentCaller } from '../../../lib/auth/context';
import { PrepareView } from './prepare-view';

// "Ihre Demo wird vorbereitet" (ADR-0006): fills the sandbox step by step while the visitor waits.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('demo.prepare');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

export default async function DemoPreparePage() {
  const caller = await currentCaller();
  if (caller?.kind !== 'demo') redirect('/demo');
  return <PrepareView />;
}
