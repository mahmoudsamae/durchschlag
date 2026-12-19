import {
  DOCUMENT_TYPE_CODES,
  DOCUMENT_TYPES,
  formatCentsDe,
  INVOICE_STATES,
  cents,
} from '@durchschlag/core';
import { LIST_SORTS, listExports, listInvoices } from '@durchschlag/db';
import { Badge, Button, Field, TextInput } from '@durchschlag/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';

import { inTenant, requireMember } from '../../lib/auth/context';
import { ExportPanel } from './export-panel';
import styles from './list.module.css';

// Tenant invoice list (ADR-0018): search, filters, keyset pagination. Every role that may read invoices, advisors too.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('invoices');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function one(value: string | string[] | undefined): string {
  return typeof value === 'string' ? value : '';
}

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const t = await getTranslations('invoices');
  const tStatus = await getTranslations('status');
  const locale = (await getLocale()) === 'en' ? 'en' : 'de';
  const member = await requireMember('invoice.read');

  const status = INVOICE_STATES.find((s) => s === one(raw['status']));
  const documentType = DOCUMENT_TYPE_CODES.find((d) => d === one(raw['type']));
  const sort = LIST_SORTS.find((s) => s === one(raw['sort'])) ?? 'date';
  const dir = one(raw['dir']) === 'asc' ? 'asc' : 'desc';
  const format =
    one(raw['format']) === 'xrechnung' || one(raw['format']) === 'zugferd'
      ? one(raw['format'])
      : '';
  const from = ISO_DATE.test(one(raw['from'])) ? one(raw['from']) : '';
  const to = ISO_DATE.test(one(raw['to'])) ? one(raw['to']) : '';
  const q = one(raw['q']).slice(0, 100);
  const after = one(raw['after']);

  const { page, exports } = await inTenant(member, async (tx) => ({
    page: await listInvoices(tx, {
      ...(q ? { q } : {}),
      ...(status ? { status } : {}),
      ...(documentType ? { documentType } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(format === 'xrechnung' || format === 'zugferd' ? { format } : {}),
      sort,
      dir,
      ...(after ? { after } : {}),
    }),
    exports: await listExports(tx, 8),
  }));

  const query = (extra: Record<string, string>) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (status) params.set('status', status);
    if (documentType) params.set('type', documentType);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (format) params.set('format', format);
    params.set('sort', sort);
    params.set('dir', dir);
    for (const [k, v] of Object.entries(extra)) {
      if (v) params.set(k, v);
      else params.delete(k);
    }
    const text = params.toString();
    return text ? `/invoices?${text}` : '/invoices';
  };

  const money = (value: number | null) =>
    value === null ? '—' : `${formatCentsDe(cents(value))} €`;

  return (
    <div className={styles['page']}>
      <header className={styles['masthead']}>
        <p className={styles['kicker']}>{t('kicker')}</p>
        <h1 className={styles['title']}>{t('title')}</h1>
        <p className={styles['intro']}>{t('intro')}</p>
      </header>

      <form className={styles['filters']} method="get" action="/invoices">
        <Field label={t('search')}>
          <TextInput name="q" defaultValue={q} maxLength={100} />
        </Field>
        <Field label={t('status')}>
          <select name="status" defaultValue={status ?? ''}>
            <option value="">{t('any')}</option>
            {INVOICE_STATES.map((s) => (
              <option key={s} value={s}>
                {tStatus(s)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('type')}>
          <select name="type" defaultValue={documentType ?? ''}>
            <option value="">{t('any')}</option>
            {DOCUMENT_TYPE_CODES.map((d) => (
              <option key={d} value={d}>
                {DOCUMENT_TYPES[d].name[locale]}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('from')}>
          <TextInput name="from" type="date" defaultValue={from} />
        </Field>
        <Field label={t('to')}>
          <TextInput name="to" type="date" defaultValue={to} />
        </Field>
        <Field label={t('format')}>
          <select name="format" defaultValue={format}>
            <option value="">{t('any')}</option>
            <option value="zugferd">{t('zugferd')}</option>
            <option value="xrechnung">{t('xrechnung')}</option>
          </select>
        </Field>
        <Field label={t('sort')}>
          <select name="sort" defaultValue={sort}>
            <option value="date">{t('sortDate')}</option>
            <option value="number">{t('sortNumber')}</option>
            <option value="total">{t('sortTotal')}</option>
          </select>
        </Field>
        <Field label={t('dir')}>
          <select name="dir" defaultValue={dir}>
            <option value="desc">{t('desc')}</option>
            <option value="asc">{t('asc')}</option>
          </select>
        </Field>
        <Button type="submit">{t('apply')}</Button>
      </form>

      <ExportPanel
        ids={page.rows.map((row) => row.id)}
        from={from}
        to={to}
        exports={exports.map((e) => ({
          id: e.id,
          kind: e.kind,
          status: e.status,
          invoiceCount: e.invoiceCount,
        }))}
      />

      {page.rows.length === 0 ? (
        <p className={styles['empty']}>{t('empty')}</p>
      ) : (
        <div className={styles['tableWrap']}>
          <table className={styles['table']}>
            <thead>
              <tr>
                <th scope="col">{t('colSelect')}</th>
                <th scope="col">{t('colNumber')}</th>
                <th scope="col">{t('colBuyer')}</th>
                <th scope="col">{t('colDate')}</th>
                <th scope="col">{t('colStatus')}</th>
                <th scope="col">{t('colType')}</th>
                <th scope="col" className={styles['money']}>
                  {t('colTotal')}
                </th>
              </tr>
            </thead>
            <tbody>
              {page.rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <input
                      type="checkbox"
                      name="selected"
                      value={row.id}
                      form="export-form"
                      aria-label={t('selectRow', { number: row.invoiceNumber ?? row.id })}
                    />
                  </td>
                  <td>
                    <Link href={`/invoices/${row.id}`}>{row.invoiceNumber ?? t('draft')}</Link>
                  </td>
                  <td>{row.buyerName ?? '—'}</td>
                  <td>{row.sortDate}</td>
                  <td>
                    <Badge state={row.status} label={tStatus(row.status)} />
                  </td>
                  <td>{DOCUMENT_TYPES[row.documentType].name[locale]}</td>
                  <td className={styles['money']}>{money(row.taxInclusive)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <nav className={styles['pager']} aria-label={t('pager')}>
        {after ? <Link href={query({ after: '' })}>{t('firstPage')}</Link> : null}
        {page.next ? <Link href={query({ after: page.next })}>{t('nextPage')}</Link> : null}
      </nav>
    </div>
  );
}
