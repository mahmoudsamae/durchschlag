import { can } from '@durchschlag/core';
import { getMasterData, paymentAudit } from '@durchschlag/db';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { inTenant, requireMember } from '../../../lib/auth/context';
import { parseNotice } from '../../../lib/auth/guard';
import { valuesOf } from '../../../lib/settings/company-form';
import { CompanyView } from './company-view';

// Company master data (ADR-0016): the only source of seller identity and payment details. Every role of the company
// reads it; only owners change it (the action and the database both check). The IBAN history is for owners.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.company');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

export default async function CompanyPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const locale = await getLocale();
  const member = await requireMember('masterData.read');
  const editable = can(member.role, 'masterData.write');
  const notice = parseNotice((await searchParams)['notice']);

  const { master, audit } = await inTenant(member, async (tx) => ({
    master: await getMasterData(tx),
    audit: editable ? await paymentAudit(tx) : [],
  }));

  return (
    <CompanyView
      notice={notice}
      stored={master !== null}
      initial={valuesOf(master)}
      editable={editable}
      audit={audit}
      locale={locale}
    />
  );
}
