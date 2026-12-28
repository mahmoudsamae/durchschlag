import { can } from '@durchschlag/core';
import { listIncoming } from '@durchschlag/db';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { inTenant, requireMember } from '../../lib/auth/context';
import { uploadsEnabled } from '../../lib/intake/config';
import { PageFrame, PageHeader } from '../components/page-header';
import { IncomingList } from './incoming-list';

// Received invoices (ADR-0021). Every role reads; the address holds search, filters and the keyset cursor.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('incoming.list');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const one = (value: string | string[] | undefined): string =>
  typeof value === 'string' ? value : '';

export default async function IncomingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const t = await getTranslations('incoming.list');
  const locale = (await getLocale()) === 'en' ? 'en' : 'de';
  const member = await requireMember('incoming.read');

  const q = one(raw['q']).slice(0, 100);
  const verdict = (['valid', 'invalid', 'other'] as const).find((v) => v === one(raw['verdict']));
  const from = ISO_DATE.test(one(raw['from'])) ? one(raw['from']) : '';
  const to = ISO_DATE.test(one(raw['to'])) ? one(raw['to']) : '';
  const after = one(raw['after']);

  const page = await inTenant(member, (tx) =>
    listIncoming(tx, {
      ...(q ? { q } : {}),
      ...(verdict ? { verdict } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(after ? { after } : {}),
    }),
  );

  const href = (cursor: string | null) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries({ q, verdict, from, to, after: cursor })) {
      if (value) params.set(key, value);
    }
    const text = params.toString();
    return text ? `/incoming?${text}` : '/incoming';
  };

  return (
    <PageFrame width="wide">
      <PageHeader kicker={t('kicker')} title={t('title')} intro={t('intro')} />
      <IncomingList
        rows={page.rows.map((row) => ({
          id: row.id,
          seller: row.sellerName,
          number: row.invoiceNumber,
          date: row.sortDate,
          dueDate: row.dueDate,
          skontoDate: row.skontoDate,
          currency: row.currency,
          payableCents: row.payableCents,
          status: row.status,
          verdict: row.verdict,
          bankWarning: row.bankWarning,
        }))}
        filters={{ q, verdict: verdict ?? '', from, to }}
        links={{
          firstPage: after ? href(null) : null,
          nextPage: page.next ? href(page.next) : null,
          upload:
            uploadsEnabled(process.env, member.kind) && can(member.role, 'incoming.write')
              ? '/incoming/new'
              : null,
        }}
        locale={locale}
      />
    </PageFrame>
  );
}
