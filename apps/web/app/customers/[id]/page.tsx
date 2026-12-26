import { can } from '@durchschlag/core';
import { getCustomer } from '@durchschlag/db';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { inTenant, requireMember } from '../../../lib/auth/context';
import { parseNotice } from '../../../lib/auth/guard';
import { customerValues } from '../../../lib/customers/form';
import { CustomerView } from '../customer-view';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('customers');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

export default async function CustomerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const member = await requireMember('customer.read');
  const { id } = await params;
  const customer = await inTenant(member, (tx) => getCustomer(tx, id));
  if (!customer) notFound();

  return (
    <CustomerView
      // A new key after archiving or restoring: the form starts again from what is stored.
      key={`${customer.id}-${String(customer.archived)}`}
      id={customer.id}
      name={customer.name}
      initial={customerValues(customer)}
      editable={can(member.role, 'customer.write')}
      archived={customer.archived}
      notice={parseNotice((await searchParams)['notice'])}
    />
  );
}
