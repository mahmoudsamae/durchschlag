import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { fakePipelineOn } from '../../../../lib/pipeline/mode';
import { demoCase } from '../../../../lib/review/demo';
import { ReviewScreen } from '../../../components/review/review-screen';
import { checkFixture, rememberFixture, xrayFixture } from './actions';

// The review screen with a fictitious fixture (scripts/build-demo.mts), without a database or a sign-in, for browser
// tests and screenshots. Exists only while the server runs with the fake pipeline (lib/pipeline/mode.ts), which a
// production deployment refuses: nobody reaches KoSIT or Gotenberg through this page.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('review');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

export default async function ReviewFixturePage({ params }: { params: Promise<{ id: string }> }) {
  if (!fakePipelineOn(process.env)) notFound();
  const demo = demoCase((await params).id);
  if (!demo) notFound();
  return (
    <ReviewScreen
      demo={demo}
      actions={{
        checkDraft: checkFixture,
        rememberTemplate: rememberFixture,
        xrayXml: xrayFixture,
      }}
    />
  );
}
