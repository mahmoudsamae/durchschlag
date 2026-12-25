import { can } from '@durchschlag/core';
import { listCustomers } from '@durchschlag/db';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { inTenant, requireMember } from '../../lib/auth/context';
import { parseNotice } from '../../lib/auth/guard';
import { CustomerListView } from './customer-list';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('customers');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

const one = (value: string | string[] | undefined): string =>
  typeof value === 'string' ? value : '';

export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const member = await requireMember('customer.read');
  const params = await searchParams;
  const q = one(params['q']).slice(0, 100);
  const archived = one(params['show']) === 'archived';
  const after = one(params['after']);
  const page = await inTenant(member, (tx) =>
    listCustomers(tx, { q, archived, ...(after ? { after } : {}) }),
  );
  const href = (cursor?: string): string => {
    const query = new URLSearchParams({
      ...(q ? { q } : {}),
      ...(archived ? { show: 'archived' } : {}),
      ...(cursor ? { after: cursor } : {}),
    }).toString();
    return query ? `/customers?${query}` : '/customers';
  };

  return (
    <CustomerListView
      rows={page.rows.map((c) => ({
        id: c.id,
        name: c.name,
        postalCode: c.address.postalCode,
        city: c.address.city,
        vatId: c.vatId,
        defaultFormat: c.defaultFormat,
      }))}
      q={q}
      archived={archived}
      canWrite={can(member.role, 'customer.write')}
      notice={parseNotice(params['notice'])}
      firstPage={after ? href() : null}
      nextPage={page.next ? href(page.next) : null}
    />
  );
}
