import {
  Button,
  buttonClassName,
  Field,
  Icon,
  Select,
  Table,
  TableCell,
  TableHeaderCell,
  TextInput,
} from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';

import type { Notice } from '../../lib/auth/guard';
import styles from '../account.module.css';
import { PageFrame, PageHeader } from '../components/page-header';
import list from '../invoices/list.module.css';

// The customer list (ADR-0020): search, active or archived, keyset pages like the invoice list (ADR-0018). The form is
// a plain GET, so it works without JavaScript and every filter lives in the address.

export interface CustomerRow {
  readonly id: string;
  readonly name: string;
  readonly postalCode: string;
  readonly city: string;
  readonly vatId: string | null;
  readonly defaultFormat: 'zugferd' | 'xrechnung';
}

export function CustomerListView({
  rows,
  q,
  archived,
  canWrite,
  notice,
  firstPage,
  nextPage,
}: {
  readonly rows: readonly CustomerRow[];
  readonly q: string;
  readonly archived: boolean;
  readonly canWrite: boolean;
  readonly notice: Notice | null;
  readonly firstPage: string | null;
  readonly nextPage: string | null;
}) {
  const t = useTranslations('customers');
  const notices = useTranslations('settings.notices');
  const filtered = q !== '' || archived;

  return (
    <PageFrame width="wide">
      <PageHeader
        kicker={t('kicker')}
        title={t('title')}
        intro={t('intro')}
        actions={
          canWrite ? (
            <Link href="/customers/new" className={buttonClassName()}>
              {t('new')}
            </Link>
          ) : null
        }
      />
      {notice ? (
        <p className={styles['notice']} role="status" data-tone="warn">
          {notices(notice)}
        </p>
      ) : null}
      <form className={list['toolbar']} method="get" action="/customers" role="search">
        <div className={list['search']}>
          <Field label={t('search')}>
            <TextInput name="q" defaultValue={q} maxLength={100} />
          </Field>
        </div>
        <Field label={t('show')}>
          <Select name="show" defaultValue={archived ? 'archived' : 'active'}>
            <option value="active">{t('active')}</option>
            <option value="archived">{t('archived')}</option>
          </Select>
        </Field>
        <div className={list['toolbarActions']}>
          <Button type="submit" variant="secondary">
            {t('apply')}
          </Button>
          {filtered ? (
            <Link href="/customers" className={list['resetLink']}>
              {t('reset')}
            </Link>
          ) : null}
        </div>
      </form>

      {rows.length === 0 ? (
        <div className={list['empty']}>
          <Icon name="users" size="lg" tone="muted" />
          <p>{filtered ? t('emptyFiltered') : t('empty')}</p>
        </div>
      ) : (
        <Table
          caption={<span className="visually-hidden">{t('tableCaption')}</span>}
          className={list['table']}
          frameClassName={list['frame']}
        >
          <thead>
            <tr>
              <TableHeaderCell>{t('fields.name')}</TableHeaderCell>
              <TableHeaderCell>{t('colPlace')}</TableHeaderCell>
              <TableHeaderCell>{t('fields.vatId')}</TableHeaderCell>
              <TableHeaderCell>{t('colFormat')}</TableHeaderCell>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <TableCell>
                  <Link href={`/customers/${row.id}`}>{row.name}</Link>
                </TableCell>
                <TableCell>{`${row.postalCode} ${row.city}`.trim() || '—'}</TableCell>
                <TableCell className={list['mono']}>{row.vatId ?? '—'}</TableCell>
                <TableCell>{t(row.defaultFormat)}</TableCell>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      {firstPage || nextPage ? (
        <nav className={list['pager']} aria-label={t('pager')}>
          {firstPage ? (
            <Link href={firstPage} className={buttonClassName({ variant: 'quiet', size: 'sm' })}>
              {t('firstPage')}
            </Link>
          ) : null}
          {nextPage ? (
            <Link href={nextPage} className={buttonClassName({ variant: 'secondary', size: 'sm' })}>
              {t('nextPage')}
              <Icon name="arrowRight" size="sm" />
            </Link>
          ) : null}
        </nav>
      ) : null}
    </PageFrame>
  );
}
