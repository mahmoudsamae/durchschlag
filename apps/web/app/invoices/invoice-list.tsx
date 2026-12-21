'use client';

import { cents, formatCentsDe } from '@durchschlag/core';
import {
  Badge,
  Button,
  buttonClassName,
  Checkbox,
  formatDateText,
  Icon,
  Table,
  TableCell,
  TableHeaderCell,
} from '@durchschlag/ui';
import type { DateLocale } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { ExportDialog } from './export-dialog';
import { ListFiltersBar } from './list-filters';
import type {
  ListExport,
  ListFilters,
  ListLinks,
  ListOption,
  ListRow,
  SortKey,
} from './list-types';
import styles from './list.module.css';

// The tenant invoice list (ADR-0018) as one view: toolbar, table with selection and bulk actions, pager and the
// export dialog. Plain props in, so the page and the /styleguide/pages fixtures render the very same component.

export interface InvoiceListProps {
  readonly rows: readonly ListRow[];
  readonly filters: ListFilters;
  readonly sort: SortKey;
  readonly dir: 'asc' | 'desc';
  readonly links: ListLinks;
  readonly statusOptions: readonly ListOption[];
  readonly typeOptions: readonly ListOption[];
  readonly exports: readonly ListExport[];
  readonly canExport: boolean;
  readonly locale: DateLocale;
  /** Where the filter form sends its GET. */
  readonly action?: string;
}

// formatCentsDe already ends in the (non-breaking) euro sign.
const money = (value: number | null): string =>
  value === null ? '—' : formatCentsDe(cents(value));

function SortHeader({
  sortKey,
  current,
  dir,
  href,
  children,
}: {
  sortKey: SortKey;
  current: SortKey;
  dir: 'asc' | 'desc';
  href: string;
  children: string;
}) {
  const t = useTranslations('invoices');
  const active = sortKey === current;
  return (
    <TableHeaderCell
      numeric={sortKey === 'total'}
      aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <Link
        href={href}
        className={styles['sortLink']}
        aria-label={t('sortBy', { column: children })}
      >
        {children}
        <Icon
          name={active ? (dir === 'asc' ? 'caretUp' : 'caretDown') : 'sortNone'}
          size="sm"
          tone={active ? 'current' : 'muted'}
        />
      </Link>
    </TableHeaderCell>
  );
}

export function InvoiceList({
  rows,
  filters,
  sort,
  dir,
  links,
  statusOptions,
  typeOptions,
  exports,
  canExport,
  locale,
  action = '/invoices',
}: InvoiceListProps) {
  const t = useTranslations('invoices');
  const tStatus = useTranslations('status');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [exportOpen, setExportOpen] = useState(false);
  const [exportScope, setExportScope] = useState<'range' | 'selection'>('range');
  const allRef = useRef<HTMLInputElement>(null);

  const ids = rows.map((r) => r.id);
  const picked = ids.filter((id) => selected.has(id));
  const all = picked.length > 0 && picked.length === ids.length;
  const some = picked.length > 0 && !all;

  useEffect(() => {
    if (allRef.current) allRef.current.indeterminate = some;
  }, [some]);

  const toggle = (id: string, on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const openExport = (scope: 'range' | 'selection') => {
    setExportScope(scope);
    setExportOpen(true);
  };

  const filtered = Object.values(filters).some(Boolean);

  return (
    <>
      <div className={styles['actionsRow']}>
        {canExport ? (
          <Button
            variant="secondary"
            icon={<Icon name="export" size="sm" />}
            onClick={() => {
              openExport(picked.length > 0 ? 'selection' : 'range');
            }}
          >
            {t('exportOpen')}
          </Button>
        ) : null}
        {links.upload ? (
          <Link href={links.upload} className={buttonClassName()}>
            <Icon name="upload" size="sm" />
            {t('uploadAction')}
          </Link>
        ) : null}
      </div>

      <ListFiltersBar
        action={action}
        filters={filters}
        sort={sort}
        dir={dir}
        statusOptions={statusOptions}
        typeOptions={typeOptions}
        resetHref={links.reset}
        locale={locale}
      />

      {picked.length > 0 ? (
        <div className={styles['bulk']} role="status">
          <span>{t('selected', { count: picked.length })}</span>
          {canExport ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                openExport('selection');
              }}
            >
              {t('exportSelection')}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="quiet"
            onClick={() => {
              setSelected(new Set());
            }}
          >
            {t('clearSelection')}
          </Button>
        </div>
      ) : null}

      {rows.length === 0 ? (
        <div className={styles['empty']}>
          <Icon name="invoice" size="lg" tone="muted" />
          <p>{filtered ? t('emptyFiltered') : t('emptyNone')}</p>
          {filtered ? (
            <Link href={links.reset} className={buttonClassName({ variant: 'secondary' })}>
              {t('reset')}
            </Link>
          ) : null}
        </div>
      ) : (
        <Table
          caption={<span className="visually-hidden">{t('tableCaption')}</span>}
          className={styles['table']}
          frameClassName={styles['frame']}
        >
          <thead>
            <tr>
              <TableHeaderCell className={styles['selectCell']}>
                <Checkbox
                  ref={allRef}
                  label={<span className="visually-hidden">{t('selectAll')}</span>}
                  checked={all}
                  onChange={(e) => {
                    setSelected(e.target.checked ? new Set(ids) : new Set());
                  }}
                />
              </TableHeaderCell>
              <SortHeader sortKey="number" current={sort} dir={dir} href={links.sort.number}>
                {t('colNumber')}
              </SortHeader>
              <TableHeaderCell>{t('colBuyer')}</TableHeaderCell>
              <SortHeader sortKey="date" current={sort} dir={dir} href={links.sort.date}>
                {t('colDate')}
              </SortHeader>
              <TableHeaderCell>{t('colStatus')}</TableHeaderCell>
              <TableHeaderCell>{t('colType')}</TableHeaderCell>
              <SortHeader sortKey="total" current={sort} dir={dir} href={links.sort.total}>
                {t('colTotal')}
              </SortHeader>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} data-selected={selected.has(row.id) ? 'true' : undefined}>
                <TableCell className={styles['selectCell']}>
                  <Checkbox
                    label={
                      <span className="visually-hidden">
                        {t('selectRow', { number: row.number ?? t('draft') })}
                      </span>
                    }
                    checked={selected.has(row.id)}
                    onChange={(e) => {
                      toggle(row.id, e.target.checked);
                    }}
                  />
                </TableCell>
                <TableCell>
                  <Link href={`/invoices/${row.id}`} className={styles['numberLink']}>
                    {row.number ?? t('draft')}
                  </Link>
                </TableCell>
                <TableCell>{row.buyer ?? '—'}</TableCell>
                <TableCell className={styles['mono']}>{formatDateText(row.date, locale)}</TableCell>
                <TableCell>
                  <Badge state={row.status} label={tStatus(row.status)} />
                </TableCell>
                <TableCell>{row.typeLabel}</TableCell>
                <TableCell numeric>{money(row.totalCents)}</TableCell>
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

      {canExport ? (
        <ExportDialog
          open={exportOpen}
          onOpenChange={setExportOpen}
          scope={exportScope}
          from={filters.from}
          to={filters.to}
          selectedIds={picked}
          exports={exports}
          locale={locale}
        />
      ) : null}
    </>
  );
}
