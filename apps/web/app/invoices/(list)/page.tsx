import { DOCUMENT_TYPE_CODES, DOCUMENT_TYPES, can, INVOICE_STATES } from '@durchschlag/core';
import { LIST_SORTS, listExports, listInvoices } from '@durchschlag/db';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { inTenant, requireMember } from '../../../lib/auth/context';
import { uploadsEnabled } from '../../../lib/intake/config';
import { PageFrame, PageHeader } from '../../components/page-header';
import { InvoiceList } from '../invoice-list';
import type { SortKey } from '../list-types';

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
  const sort: SortKey = LIST_SORTS.find((s) => s === one(raw['sort'])) ?? 'date';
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

  const href = (extra: Record<string, string>, keepSort = true) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (status) params.set('status', status);
    if (documentType) params.set('type', documentType);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (format) params.set('format', format);
    if (keepSort) {
      params.set('sort', sort);
      params.set('dir', dir);
    }
    for (const [k, v] of Object.entries(extra)) {
      if (v) params.set(k, v);
      else params.delete(k);
    }
    const text = params.toString();
    return text ? `/invoices?${text}` : '/invoices';
  };
  // The current column flips; another column starts with its natural direction (newest and largest first).
  const sortHref = (key: SortKey) =>
    href({
      sort: key,
      dir: key === sort ? (dir === 'asc' ? 'desc' : 'asc') : key === 'number' ? 'asc' : 'desc',
      after: '',
    });

  return (
    <PageFrame width="wide">
      <PageHeader kicker={t('kicker')} title={t('title')} intro={t('intro')} />
      <InvoiceList
        rows={page.rows.map((row) => ({
          id: row.id,
          number: row.invoiceNumber,
          buyer: row.buyerName,
          date: row.sortDate,
          status: row.status,
          typeLabel: DOCUMENT_TYPES[row.documentType].name[locale],
          totalCents: row.taxInclusive,
        }))}
        filters={{
          q,
          status: status ?? '',
          type: documentType ?? '',
          from,
          to,
          format,
        }}
        sort={sort}
        dir={dir}
        links={{
          sort: { date: sortHref('date'), number: sortHref('number'), total: sortHref('total') },
          reset: '/invoices',
          firstPage: after ? href({ after: '' }) : null,
          nextPage: page.next ? href({ after: page.next }) : null,
          upload:
            uploadsEnabled(process.env, member.kind) && can(member.role, 'upload.create')
              ? '/invoices/new'
              : null,
        }}
        statusOptions={INVOICE_STATES.map((s) => ({ value: s, label: tStatus(s) }))}
        typeOptions={DOCUMENT_TYPE_CODES.map((d) => ({
          value: d,
          label: DOCUMENT_TYPES[d].name[locale],
        }))}
        exports={exports.map((e) => ({
          id: e.id,
          kind: e.kind,
          status: e.status,
          invoiceCount: e.invoiceCount,
        }))}
        canExport={can(member.role, 'invoice.export')}
        locale={locale}
      />
    </PageFrame>
  );
}
