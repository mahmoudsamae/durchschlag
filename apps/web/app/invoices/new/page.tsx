import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { requireMember } from '../../../lib/auth/context';
import { uploadsEnabled } from '../../../lib/intake/config';
import { UploadScreen } from '../../components/upload/upload-screen';

// Upload of an invoice into the session's company (ADR-0013, ADR-0017). Exists only while DURCHSCHLAG_UPLOADS=1; in
// production only for a demo sandbox, which has the limits of ADR-0006 (lib/intake/config.ts).

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('upload');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

export default async function NewInvoicePage() {
  const member = await requireMember('upload.create');
  if (!uploadsEnabled(process.env, member.kind)) notFound();
  return (
    <UploadScreen
      demo={member.kind === 'demo'}
      endpoints={{
        upload: '/api/invoices/uploads',
        status: '/api/invoices/uploads',
        reviewBefore: '/invoices/',
        reviewAfter: '/review',
      }}
    />
  );
}
