'use client';

import { Button, DateInput, Drawer, Field, Icon, Select, TextInput } from '@durchschlag/ui';
import type { DateLocale } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';

import type { ListFilters, ListOption } from './list-types';
import styles from './list.module.css';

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
  const t = useTranslations('invoices');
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
      {/* The browser sends the ISO date the server reads, whatever format is typed. */}
      <input type="hidden" name={name} value={ISO_DATE.test(value) ? value : ''} />
    </>
  );
}

function Fields({
  filters,
  statusOptions,
  typeOptions,
  locale,
}: {
  filters: ListFilters;
  statusOptions: readonly ListOption[];
  typeOptions: readonly ListOption[];
  locale: DateLocale;
}) {
  const t = useTranslations('invoices');
  return (
    <>
      <Field label={t('status')}>
        <Select name="status" defaultValue={filters.status}>
          <option value="">{t('any')}</option>
          {statusOptions.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t('type')}>
        <Select name="type" defaultValue={filters.type}>
          <option value="">{t('any')}</option>
          {typeOptions.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>
      <DateField name="from" label={t('from')} initial={filters.from} locale={locale} />
      <DateField name="to" label={t('to')} initial={filters.to} locale={locale} />
      <Field label={t('format')}>
        <Select name="format" defaultValue={filters.format}>
          <option value="">{t('any')}</option>
          <option value="zugferd">{t('zugferd')}</option>
          <option value="xrechnung">{t('xrechnung')}</option>
        </Select>
      </Field>
    </>
  );
}

/**
 * One compact toolbar: search first, then status, type, date range and format. Below 48 rem the filters move into
 * a drawer behind one "Filter" button (the search stays in the bar); the form is a plain GET, so it works without
 * JavaScript and every filter lives in the address.
 */
export function ListFiltersBar({
  action,
  filters,
  sort,
  dir,
  statusOptions,
  typeOptions,
  resetHref,
  locale,
}: {
  action: string;
  filters: ListFilters;
  sort: string;
  dir: string;
  statusOptions: readonly ListOption[];
  typeOptions: readonly ListOption[];
  resetHref: string;
  locale: DateLocale;
}) {
  const t = useTranslations('invoices');
  const [open, setOpen] = useState(false);
  const active = [filters.status, filters.type, filters.from, filters.to, filters.format].filter(
    Boolean,
  ).length;
  const anything = active > 0 || filters.q !== '';
  const sortFields = (
    <>
      <input type="hidden" name="sort" value={sort} />
      <input type="hidden" name="dir" value={dir} />
    </>
  );

  return (
    <>
      <form className={styles['toolbar']} method="get" action={action} role="search">
        {sortFields}
        <div className={styles['search']}>
          <Field label={t('search')}>
            <TextInput name="q" defaultValue={filters.q} maxLength={100} />
          </Field>
        </div>
        <div className={styles['inlineFilters']}>
          <Fields
            filters={filters}
            statusOptions={statusOptions}
            typeOptions={typeOptions}
            locale={locale}
          />
        </div>
        <div className={styles['toolbarActions']}>
          <Button type="submit" variant="secondary" className={styles['applyInline']}>
            {t('apply')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            className={styles['filterButton']}
            icon={<Icon name="filter" size="sm" />}
            aria-haspopup="dialog"
            onClick={() => {
              setOpen(true);
            }}
          >
            {t('filterButton')}
            {active > 0 ? <span className={styles['count']}>{active}</span> : null}
          </Button>
          {anything ? (
            <Link href={resetHref} className={styles['resetLink']}>
              {t('reset')}
            </Link>
          ) : null}
        </div>
      </form>
      <Drawer open={open} onOpenChange={setOpen} title={t('filterTitle')} closeLabel={t('close')}>
        <form className={styles['drawerForm']} method="get" action={action}>
          {sortFields}
          <input type="hidden" name="q" value={filters.q} />
          <Fields
            filters={filters}
            statusOptions={statusOptions}
            typeOptions={typeOptions}
            locale={locale}
          />
          <Button type="submit">{t('apply')}</Button>
        </form>
      </Drawer>
    </>
  );
}
