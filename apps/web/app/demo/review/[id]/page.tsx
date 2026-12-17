import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { resolveReviewSubject } from '../../../../lib/intake/review';
import { ReviewScreen } from './review-screen';

// Review screen. The three demos are fixtures (scripts/build-demo.mts); with uploads switched on, an uploaded
// invoice of the demo tenant opens here too, by its invoice id (ADR-0013): its PDF and empty fields (manual entry).
// Not indexed: it is a demo of an app screen, not a public page.

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('review');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

export default async function ReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const demo = await resolveReviewSubject((await params).id);
  if (!demo) notFound();
  return <ReviewScreen demo={demo} />;
}
