import { Skeleton } from '@durchschlag/ui';
import { getTranslations } from 'next-intl/server';

import { PageFrame, PageHeader } from '../../components/page-header';
import styles from '../list.module.css';

// Shown while the list loads: the header is real, the toolbar and the rows are placeholders in the same places.

export default async function Loading() {
  const t = await getTranslations('invoices');
  return (
    <PageFrame width="wide">
      <PageHeader kicker={t('kicker')} title={t('title')} intro={t('intro')} />
      <div aria-busy="true" aria-live="polite" className={styles['loading']}>
        <span className="visually-hidden">{t('loading')}</span>
        <Skeleton height="2.625rem" />
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} height="2.75rem" variant="block" />
        ))}
      </div>
    </PageFrame>
  );
}
