import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';

import { TEST_KEYS, TURNSTILE_ACTION } from '../../../../lib/demo/turnstile';
import { guardFixtures } from '../../../../lib/fixtures/guard';
import { valuesOf } from '../../../../lib/settings/company-form';
import { CustomerListView } from '../../../customers/customer-list';
import { CustomerView } from '../../../customers/customer-view';
import { DashboardView } from '../../../dashboard-view';
import { DemoBanner } from '../../../demo/banner';
import { BusyView, DemoView } from '../../../demo/demo-view';
import { PrepareView } from '../../../demo/prepare/prepare-view';
import { IncomingView } from '../../../incoming/[id]/incoming-view';
import { IncomingList } from '../../../incoming/incoming-list';
import { InvoiceList } from '../../../invoices/invoice-list';
import { PageFrame, PageHeader } from '../../../components/page-header';
import { TourFixture } from '../../../components/tour/fixture';
import { OperatorView } from '../../../operator/operator-view';
import { BillingView } from '../../../settings/billing/billing-view';
import { CompanyView } from '../../../settings/company/company-view';
import {
  AUDIT_ROWS,
  CUSTOMER_FORM_VALUES,
  CUSTOMER_ROWS,
  BILLING_FREE,
  BILLING_PRO,
  DASHBOARD_NEW,
  DASHBOARD_PROPS,
  EMPTY_FILTERS,
  LIST_PROPS,
  LIST_ROWS,
  OPERATOR_PROPS,
} from '../fixtures';
import { InHeader } from '../in-header';
import {
  INCOMING_ROWS,
  incomingBankWarning,
  incomingDetail,
  incomingInvalid,
} from '../incoming-fixtures';

// The real list, dashboard and settings views with fictitious static data (no database, no sign-in), so the
// browser tests (accessibility, keyboard) run in CI. 404 in production (lib/fixtures/guard.ts).

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Seiten-Fixtures',
  robots: { index: false, follow: false },
};

const PAGES = [
  'list',
  'list-empty',
  'list-filtered',
  'dashboard',
  'dashboard-new',
  'operator',
  'tour',
  'settings',
  'billing',
  'billing-pro',
  'customers',
  'customer-form',
  'incoming',
  'incoming-detail',
  'incoming-bank',
  'incoming-invalid',
  'demo-start',
  'demo-running',
  'demo-prepare',
  'demo-busy',
  'demo-banner',
] as const;

export default async function FixturePage({ params }: { params: Promise<{ page: string }> }) {
  guardFixtures();
  const { page } = await params;
  const t = await getTranslations('invoices');
  const locale = (await getLocale()) === 'en' ? 'en' : 'de';
  if (!PAGES.find((p) => p === page)) notFound();

  const tIncoming = await getTranslations('incoming.list');

  switch (page) {
    case 'demo-start':
    case 'demo-running':
      return (
        <DemoView
          visitor={page === 'demo-running' ? 'demo' : 'none'}
          siteKey={TEST_KEYS.sitePasses}
          action={TURNSTILE_ACTION}
        />
      );
    case 'demo-prepare':
      return <PrepareView active={false} />;
    case 'demo-busy':
      return <BusyView />;
    case 'demo-banner':
      return (
        <>
          <InHeader>
            <DemoBanner
              expiresAt="2099-01-01T00:00:00Z"
              minutesLeft={23 * 60 + 12}
              ready
              incomplete={false}
              siteKey={TEST_KEYS.sitePasses}
              action={TURNSTILE_ACTION}
            />
          </InHeader>
          <PageFrame width="wide">
            <PageHeader
              kicker={tIncoming('kicker')}
              title={tIncoming('title')}
              intro={tIncoming('intro')}
            />
            <IncomingList
              rows={INCOMING_ROWS}
              filters={{ q: '', verdict: '', from: '', to: '' }}
              links={{ firstPage: null, nextPage: null, upload: '/incoming/new' }}
              locale={locale}
            />
          </PageFrame>
        </>
      );
    case 'incoming':
      return (
        <PageFrame width="wide">
          <PageHeader
            kicker={tIncoming('kicker')}
            title={tIncoming('title')}
            intro={tIncoming('intro')}
          />
          <IncomingList
            rows={INCOMING_ROWS}
            filters={{ q: '', verdict: '', from: '', to: '' }}
            links={{ firstPage: null, nextPage: null, upload: '/incoming/new' }}
            locale={locale}
          />
        </PageFrame>
      );
    case 'incoming-detail':
      return <IncomingView data={incomingDetail()} canWrite canExport />;
    case 'incoming-bank':
      return <IncomingView data={incomingBankWarning()} canWrite canExport />;
    case 'incoming-invalid':
      return <IncomingView data={incomingInvalid(locale)} canWrite canExport />;
    case 'dashboard':
      return <DashboardView {...DASHBOARD_PROPS} locale={locale} />;
    case 'operator':
      return <OperatorView {...OPERATOR_PROPS} locale={locale} />;
    case 'dashboard-new':
      return <DashboardView {...DASHBOARD_NEW} locale={locale} />;
    case 'tour':
      return (
        <>
          <TourFixture />
          <DashboardView {...DASHBOARD_PROPS} locale={locale} />
        </>
      );
    case 'settings':
      return (
        <CompanyView
          notice={null}
          stored
          initial={valuesOf(null)}
          editable
          audit={AUDIT_ROWS.map((r) => ({
            at: r.at,
            field: r.field,
            oldMasked: r.from,
            newMasked: r.to,
          }))}
          locale={locale}
        />
      );
    case 'customers':
      return (
        <CustomerListView
          rows={CUSTOMER_ROWS}
          q=""
          archived={false}
          canWrite
          notice={null}
          firstPage={null}
          nextPage={null}
        />
      );
    case 'customer-form':
      return (
        <CustomerView
          id={CUSTOMER_ROWS[1].id}
          name={CUSTOMER_FORM_VALUES.name}
          initial={CUSTOMER_FORM_VALUES}
          editable
          archived={false}
          notice={null}
        />
      );
    case 'billing':
      return <BillingView {...BILLING_FREE} locale={locale} />;
    case 'billing-pro':
      return <BillingView {...BILLING_PRO} locale={locale} />;
    case 'list-empty':
      return (
        <PageFrame width="wide">
          <PageHeader kicker={t('kicker')} title={t('title')} intro={t('intro')} />
          <InvoiceList {...LIST_PROPS} locale={locale} rows={[]} filters={EMPTY_FILTERS} />
        </PageFrame>
      );
    case 'list-filtered':
      return (
        <PageFrame width="wide">
          <PageHeader kicker={t('kicker')} title={t('title')} intro={t('intro')} />
          <InvoiceList
            {...LIST_PROPS}
            locale={locale}
            rows={LIST_ROWS.filter((r) => r.status === 'finalized')}
            filters={{
              ...EMPTY_FILTERS,
              status: 'finalized',
              from: '2026-12-01',
              to: '2026-12-31',
            }}
            sort="total"
            dir="asc"
          />
        </PageFrame>
      );
    default:
      return (
        <PageFrame width="wide">
          <PageHeader kicker={t('kicker')} title={t('title')} intro={t('intro')} />
          <InvoiceList {...LIST_PROPS} locale={locale} rows={LIST_ROWS} filters={EMPTY_FILTERS} />
        </PageFrame>
      );
  }
}
