'use client';

import type { IncomingStatus, IncomingVerdict } from '@durchschlag/core';
import {
  Button,
  buttonClassName,
  DateInput,
  type DateLocale,
  Field,
  formatDateText,
  Icon,
  Select,
  Table,
  TableCell,
  TableHeaderCell,
  TextInput,
} from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';

import { StatusBadge, VerdictBadge } from './badges';
import styles from './incoming.module.css';
import { money } from './money';

// The list of received invoices (ADR-0021): search, filters in the address, keyset pages. Plain props in, so the page
// and the /styleguide/pages fixtures render the very same component.

export interface IncomingListProps {
  readonly rows: readonly {
    readonly id: string;
    readonly seller: string;
    readonly number: string;
    readonly date: string;
    readonly dueDate: string | null;
    readonly skontoDate: string | null;
    readonly currency: string | null;
    readonly payableCents: number | null;
    readonly status: IncomingStatus;
    readonly verdict: IncomingVerdict;
    readonly bankWarning: boolean;
  }[];
  readonly filters: {
    readonly q: string;
    readonly verdict: string;
    readonly from: string;
    readonly to: string;
  };
  readonly links: {
    readonly firstPage: string | null;
    readonly nextPage: string | null;
    /** Null while uploads are off or the role may not add files. */
    readonly upload: string | null;
  };
  readonly locale: DateLocale;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function DateField({
  name,
  label,
  initial,
  locale,
}: {
  name: string;
  label: string;
  initial: string;
  locale: DateLocale;
}) {
  const t = useTranslations('incoming.list');
  const [value, setValue] = useState(initial);
  const [invalid, setInvalid] = useState(false);
  return (
    <>
      <Field label={label} error={invalid ? t('dateInvalid') : undefined}>
        <DateInput
          locale={locale}
          value={value}
          placeholder={t('datePlaceholder')}
          onValueChange={(iso, text) => {
            setValue(iso ?? text);
            setInvalid(iso === null && text.trim() !== '');
          }}
        />
      </Field>
      <input type="hidden" name={name} value={ISO_DATE.test(value) ? value : ''} />
    </>
  );
}

export function IncomingList({ rows, filters, links, locale }: IncomingListProps) {
  const t = useTranslations('incoming.list');
  const date = (iso: string | null) => (iso === null ? '—' : formatDateText(iso, locale));
  const filtered = Object.values(filters).some(Boolean);

  return (
    <>
      {links.upload ? (
        <div className={styles['actionsRow']}>
          <Link href={links.upload} className={buttonClassName()}>
            <Icon name="upload" size="sm" />
            {t('add')}
          </Link>
        </div>
      ) : null}

      <form className={styles['toolbar']} method="get" action="/incoming" role="search">
        <Field label={t('search')}>
          <TextInput name="q" defaultValue={filters.q} maxLength={100} />
        </Field>
        <Field label={t('verdict')}>
          <Select name="verdict" defaultValue={filters.verdict}>
            <option value="">{t('any')}</option>
            <option value="valid">{t('valid')}</option>
            <option value="invalid">{t('invalid')}</option>
            <option value="other">{t('other')}</option>
          </Select>
        </Field>
        <DateField name="from" label={t('from')} initial={filters.from} locale={locale} />
        <DateField name="to" label={t('to')} initial={filters.to} locale={locale} />
        <div className={styles['toolbarActions']}>
          <Button type="submit" variant="secondary">
            {t('apply')}
          </Button>
          {filtered ? <Link href="/incoming">{t('reset')}</Link> : null}
        </div>
      </form>

      {rows.length === 0 ? (
        <div className={styles['empty']}>
          <Icon name="invoice" size="lg" tone="muted" />
          <p>{filtered ? t('emptyFiltered') : t('emptyNone')}</p>
        </div>
      ) : (
        <Table
          caption={<span className="visually-hidden">{t('caption')}</span>}
          frameClassName={styles['frame']}
        >
          <thead>
            <tr>
              <TableHeaderCell>{t('colSeller')}</TableHeaderCell>
              <TableHeaderCell>{t('colNumber')}</TableHeaderCell>
              <TableHeaderCell>{t('colDate')}</TableHeaderCell>
              <TableHeaderCell>{t('colDue')}</TableHeaderCell>
              <TableHeaderCell>{t('colVerdict')}</TableHeaderCell>
              <TableHeaderCell>{t('colStatus')}</TableHeaderCell>
              <TableHeaderCell numeric>{t('colTotal')}</TableHeaderCell>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <TableCell>
                  <Link href={`/incoming/${row.id}`} className={styles['rowLink']}>
                    {row.seller || t('noSeller')}
                  </Link>
                  {row.bankWarning ? (
                    <span className={styles['flag']}>
                      <Icon name="warning" size="sm" />
                      {t('bankFlag')}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell>{row.number || '—'}</TableCell>
                <TableCell className={styles['mono']}>{date(row.date)}</TableCell>
                <TableCell className={styles['mono']}>
                  {date(row.dueDate)}
                  {row.skontoDate ? (
                    <span className={styles['sub']}>
                      {t('skontoUntil', { date: date(row.skontoDate) })}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell>
                  <VerdictBadge verdict={row.verdict} />
                </TableCell>
                <TableCell>
                  <StatusBadge status={row.status} />
                </TableCell>
                <TableCell numeric>{money(row.payableCents, row.currency)}</TableCell>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      {links.firstPage || links.nextPage ? (
        <nav className={styles['pager']} aria-label={t('pager')}>
          {links.firstPage ? (
            <Link
              href={links.firstPage}
              className={buttonClassName({ variant: 'quiet', size: 'sm' })}
            >
              {t('firstPage')}
            </Link>
          ) : null}
          {links.nextPage ? (
            <Link
              href={links.nextPage}
              className={buttonClassName({ variant: 'secondary', size: 'sm' })}
            >
              {t('nextPage')}
              <Icon name="arrowRight" size="sm" />
            </Link>
          ) : null}
        </nav>
      ) : null}
    </>
  );
}
