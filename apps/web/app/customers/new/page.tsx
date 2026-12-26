import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { requireMember } from '../../../lib/auth/context';
import { EMPTY_CUSTOMER } from '../../../lib/customers/form';
import { CustomerView } from '../customer-view';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('customers');
  return { title: t('newTitle'), robots: { index: false, follow: false } };
}

export default async function NewCustomerPage() {
  await requireMember('customer.write');
  return <CustomerView id="" initial={EMPTY_CUSTOMER} editable archived={false} notice={null} />;
}
