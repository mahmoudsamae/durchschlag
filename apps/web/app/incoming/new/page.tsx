import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { requireMember } from '../../../lib/auth/context';
import { uploadsEnabled } from '../../../lib/intake/config';
import { PageFrame, PageHeader } from '../../components/page-header';
import { IncomingUpload } from './incoming-upload';

// Adding a received invoice (ADR-0021). Exists only while uploads are switched on (ADR-0013).

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('incoming.upload');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

export default async function NewIncomingPage() {
  const member = await requireMember('incoming.write');
  if (!uploadsEnabled(process.env, member.kind)) notFound();
  const t = await getTranslations('incoming.upload');
  return (
    <PageFrame width="form">
      <PageHeader kicker={t('kicker')} title={t('title')} intro={t('intro')} />
      <IncomingUpload demo={member.kind === 'demo'} />
    </PageFrame>
  );
}
