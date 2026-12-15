import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { demoCase } from '../../../../lib/review/demo';
import { PreferenceBar } from '../../../styleguide/preference-bar';
import { ReviewScreen } from './review-screen';

// Review screen with demo data: no backend, no database, no AI call, no upload. The three demos are fixtures
// (scripts/build-demo.mts). Not indexed: it is a demo of an app screen, not a public page.

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('review');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

export default async function ReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const demo = demoCase((await params).id);
  if (!demo) notFound();
  return <ReviewScreen demo={demo} preferences={<PreferenceBar />} />;
}
