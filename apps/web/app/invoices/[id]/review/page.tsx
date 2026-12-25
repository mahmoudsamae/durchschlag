import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { findDuplicateInvoices, hitAiLimit } from '@durchschlag/db';
import Link from 'next/link';

import { inTenant, requireMember } from '../../../../lib/auth/context';
import { tenantSubject } from '../../../../lib/invoices/subject';
import { ReviewScreen } from '../../../demo/review/[id]/review-screen';
import {
  checkDraftAction,
  confirmReviewAction,
  rememberTemplateAction,
  saveBuyerAction,
  searchCustomersAction,
  xrayXmlAction,
} from '../actions';

// The review screen of an invoice of a real company (ADR-0017): the same screen as the demo's, with this company's
// server actions, its master data and its number range. The browser sends only an id and the form; seller and
// payment come from the database. An invoice that is not in review goes back to its own page.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('review');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export default async function InvoiceReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const member = await requireMember('invoice.write');
  if (!UUID.test(id)) notFound();
  const found = await inTenant(member, async (tx) => {
    const subject = await tenantSubject(member, tx, id);
    const document = subject?.invoice.sourceDocumentId;
    return {
      subject,
      duplicates: await findDuplicateInvoices(tx, id),
      aiLimit: document ? await hitAiLimit(tx, document) : false,
    };
  });
  if (!found.subject) redirect(`/invoices/${id}`);
  const t = await getTranslations('invoices');
  return (
    <>
      {found.aiLimit ? (
        <aside role="status">
          <p>
            {t('aiLimit')} <Link href="/settings/billing">{t('aiLimitLink')}</Link>
          </p>
        </aside>
      ) : null}
      {found.duplicates.length > 0 ? (
        <aside role="status">
          {found.duplicates.map((hit) => (
            <p key={`${hit.reason}-${hit.id}`}>
              {hit.reason === 'printed_number' ? t('dupNumber') : t('dupGross')}{' '}
              <Link href={`/invoices/${hit.id}`}>
                {hit.invoiceNumber ?? hit.printedNumber ?? hit.id}
              </Link>
            </p>
          ))}
        </aside>
      ) : null}
      <ReviewScreen
        demo={found.subject.subject}
        actions={{
          checkDraft: checkDraftAction,
          rememberTemplate: rememberTemplateAction,
          xrayXml: xrayXmlAction,
          confirm: confirmReviewAction,
          customers: { search: searchCustomersAction, saveBuyer: saveBuyerAction },
        }}
      />
    </>
  );
}
