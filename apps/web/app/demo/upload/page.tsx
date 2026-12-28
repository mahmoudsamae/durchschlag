import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { uploadsEnabled } from '../../../lib/intake/config';
import { UploadScreen } from './upload-screen';

// Upload of an own invoice (ADR-0013). Exists only while DURCHSCHLAG_UPLOADS=1 (never in production before the abuse
// limits of session 8). Not indexed.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('upload');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

export default function UploadPage() {
  if (!uploadsEnabled(process.env)) notFound();
  return <UploadScreen demo />;
}
