import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { requireMember } from '../../../lib/auth/context';
import { uploadsEnabled } from '../../../lib/intake/config';
import { UploadScreen } from '../../demo/upload/upload-screen';

// Upload of an invoice into the signed-in member's company (ADR-0013, ADR-0017): the demo's screen, pointed at the
// company's routes. Exists only while DURCHSCHLAG_UPLOADS=1 (never in production before the abuse limits of session 8).

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('upload');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

export default async function NewInvoicePage() {
  if (!uploadsEnabled(process.env)) notFound();
  await requireMember('upload.create');
  return (
    <UploadScreen
      endpoints={{
        upload: '/api/invoices/uploads',
        status: '/api/invoices/uploads',
        reviewBefore: '/invoices/',
        reviewAfter: '/review',
      }}
    />
  );
}
