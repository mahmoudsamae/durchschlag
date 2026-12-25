import { Button, buttonClassName, Card } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';

import type { Notice } from '../../lib/auth/guard';
import type { CustomerValues } from '../../lib/customers/form';
import styles from '../account.module.css';
import { PageFrame, PageHeader } from '../components/page-header';
import { archiveCustomerAction } from './actions';
import { CustomerForm } from './customer-form';

// One customer (ADR-0020), new or existing: the pages fill it from the database, /styleguide/pages from fixtures.
// There is no delete: invoices point at their customer, so a customer is archived.

export function CustomerView({
  id,
  name,
  initial,
  editable,
  archived,
  notice,
}: {
  readonly id: string;
  /** Undefined for a new customer. */
  readonly name?: string | undefined;
  readonly initial: CustomerValues;
  readonly editable: boolean;
  readonly archived: boolean;
  readonly notice: Notice | null;
}) {
  const t = useTranslations('customers');
  const notices = useTranslations('settings.notices');

  return (
    <PageFrame width="form">
      <PageHeader
        kicker={t('kicker')}
        title={name ?? t('newTitle')}
        intro={archived ? t('archivedIntro') : t('formIntro')}
        actions={
          <Link href="/customers" className={buttonClassName({ variant: 'quiet' })}>
            {t('back')}
          </Link>
        }
      />
      {notice ? (
        <p
          className={styles['notice']}
          role="status"
          data-tone={notice === 'saved' ? 'ok' : 'warn'}
        >
          {notices(notice)}
        </p>
      ) : null}
      <CustomerForm id={id} initial={initial} editable={editable && !archived} />
      {editable && id !== '' ? (
        <Card title={archived ? t('restoreTitle') : t('archiveTitle')}>
          <form action={archiveCustomerAction} className={styles['inline']}>
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="archived" value={archived ? 'false' : 'true'} />
            <p className={styles['muted']}>{archived ? t('restoreText') : t('archiveText')}</p>
            <Button type="submit" variant="secondary">
              {archived ? t('restore') : t('archive')}
            </Button>
          </form>
        </Card>
      ) : null}
    </PageFrame>
  );
}
