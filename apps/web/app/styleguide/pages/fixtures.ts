import { EMPTY_CUSTOMER, type CustomerValues } from '../../../lib/customers/form';
import type { DashboardProps } from '../../dashboard-view';
import type { OperatorViewProps } from '../../operator/operator-view';
import type { InvoiceListProps } from '../../invoices/invoice-list';
import type { BillingViewProps } from '../../settings/billing/billing-view';
import { fixtureAction } from './fixture-action';

// Fictitious data only (AGENTS.md rule 1): invented companies, no real names, VAT IDs or IBANs.

export const NOW_MS = Date.UTC(2026, 11, 21, 10, 30);
const minutes = (n: number) => NOW_MS - n * 60_000;

export const LIST_ROWS: InvoiceListProps['rows'] = [
  {
    id: 'f1',
    number: '2026-0012',
    buyer: 'Hafenkontor Nord GmbH',
    date: '2026-12-18',
    status: 'finalized',
    typeLabel: 'Rechnung',
    totalCents: 238000,
  },
  {
    id: 'f2',
    number: '2026-0011',
    buyer: 'Atelier Lindenhof',
    date: '2026-12-15',
    status: 'sent',
    typeLabel: 'Rechnung',
    totalCents: 59500,
  },
  {
    id: 'f3',
    number: null,
    buyer: 'Bäckerei Sonnenschein OHG',
    date: '2026-12-14',
    status: 'in_review',
    typeLabel: 'Rechnung',
    totalCents: 17850,
  },
  {
    id: 'f4',
    number: '2026-0010',
    buyer: 'Hafenkontor Nord GmbH',
    date: '2026-12-09',
    status: 'cancelled',
    typeLabel: 'Rechnung',
    totalCents: 119000,
  },
  {
    id: 'f5',
    number: '2026-0009',
    buyer: 'Hafenkontor Nord GmbH',
    date: '2026-12-09',
    status: 'finalized',
    typeLabel: 'Stornorechnung',
    totalCents: -119000,
  },
  {
    id: 'f6',
    number: null,
    buyer: 'Gartenbau Wiese',
    date: '2026-12-03',
    status: 'validation_failed',
    typeLabel: 'Rechnung',
    totalCents: 41650,
  },
  {
    id: 'f7',
    number: '2026-0008',
    buyer: 'Praxis am Markt',
    date: '2026-11-27',
    status: 'finalized',
    typeLabel: 'Rechnung',
    totalCents: 1234500,
  },
  {
    id: 'f8',
    number: null,
    buyer: null,
    date: '2026-11-20',
    status: 'extracted',
    typeLabel: 'Rechnung',
    totalCents: null,
  },
];

export const LIST_PROPS: Omit<InvoiceListProps, 'rows' | 'filters'> = {
  sort: 'date',
  dir: 'desc',
  links: {
    sort: {
      date: '/styleguide/pages/list?sort=date&dir=asc',
      number: '/styleguide/pages/list?sort=number&dir=asc',
      total: '/styleguide/pages/list?sort=total&dir=desc',
    },
    reset: '/styleguide/pages/list',
    firstPage: null,
    nextPage: '/styleguide/pages/list?after=next',
    upload: '/invoices/new',
  },
  statusOptions: [
    { value: 'in_review', label: 'In Prüfung' },
    { value: 'finalized', label: 'Festgeschrieben' },
    { value: 'sent', label: 'Versendet' },
    { value: 'cancelled', label: 'Storniert' },
  ],
  typeOptions: [
    { value: '380', label: 'Rechnung' },
    { value: '381', label: 'Gutschrift' },
  ],
  exports: [
    { id: 'e1', kind: 'gobd', status: 'ready', invoiceCount: 12 },
    { id: 'e2', kind: 'csv', status: 'running', invoiceCount: 12 },
  ],
  canExport: true,
  locale: 'de',
  action: '/styleguide/pages/list',
};

export const EMPTY_FILTERS: InvoiceListProps['filters'] = {
  q: '',
  status: '',
  type: '',
  from: '',
  to: '',
  format: '',
};

export const DASHBOARD_PROPS: DashboardProps = {
  stats: {
    finalizedCount: 9,
    correctionCount: 1,
    finalizedGrossCents: 2_364_500,
    inReview: 2,
    validationFailed: 1,
    processing: { kind: 'minutes', minutes: 14 },
  },
  activity: [
    { seq: 10, action: 'invoice.finalized', atMs: minutes(12) },
    { seq: 9, action: 'invoice.finalized', atMs: minutes(12) },
    { seq: 8, action: 'validation.passed', atMs: minutes(12) },
    { seq: 7, action: 'invoice.finalized', atMs: minutes(12) },
    { seq: 6, action: 'validation.passed', atMs: minutes(35) },
    { seq: 5, action: 'review.confirmed', atMs: minutes(41) },
    { seq: 4, action: 'validation.rejected', atMs: minutes(60 * 5) },
    { seq: 3, action: 'export.created', atMs: minutes(60 * 26) },
    { seq: 2, action: 'masterdata.changed', atMs: minutes(60 * 24 * 3) },
  ],
  hasMasterData: false,
  onboarding: null,
  uploadHref: '/invoices/new',
  locale: 'de',
  nowMs: NOW_MS,
};

export const OPERATOR_PROPS: Omit<OperatorViewProps, 'locale'> = {
  queue: { waiting: 3, oldestSeconds: 4 },
  maxSandboxes: 200,
  metrics: {
    counts: [
      { type: 'convert', status: 'done', jobs: 412 },
      { type: 'convert', status: 'queued', jobs: 2 },
      { type: 'extract', status: 'done', jobs: 398 },
      { type: 'extract', status: 'failed', jobs: 1 },
      { type: 'render_artifacts', status: 'dead', jobs: 2 },
      { type: 'render_artifacts', status: 'done', jobs: 120 },
    ],
    failures: [
      {
        type: 'extract',
        status: 'failed',
        code: 'timeout',
        jobs: 1,
        lastAt: new Date(minutes(2)),
      },
      {
        type: 'render_artifacts',
        status: 'dead',
        code: 'gotenberg_unavailable',
        jobs: 2,
        lastAt: new Date(minutes(60 * 3)),
      },
    ],
    durations: [
      { type: 'convert', jobs: 412, p50Ms: 104, p95Ms: 390 },
      { type: 'extract', jobs: 398, p50Ms: 61, p95Ms: 1_840 },
      { type: 'render_artifacts', jobs: 120, p50Ms: 1_210, p95Ms: 2_950 },
    ],
    aiSpentMicros: 41_230,
    aiReservedMicros: 0,
    liveSandboxes: 12,
  },
};

/** A company on its first day. */
export const DASHBOARD_NEW: DashboardProps = {
  ...DASHBOARD_PROPS,
  stats: {
    finalizedCount: 0,
    correctionCount: 0,
    finalizedGrossCents: 0,
    inReview: 1,
    validationFailed: 0,
    processing: { kind: 'too-few', missing: 5 },
  },
  activity: [{ seq: 1, action: 'masterdata.changed', atMs: minutes(0) }],
  hasMasterData: true,
  onboarding: {
    state: {
      masterData: true,
      numbers: false,
      customer: false,
      finalized: false,
      team: false,
      dismissed: false,
    },
    links: {
      masterData: '/settings/company',
      numbers: '/settings/numbers',
      customer: '/customers',
      finalized: '/invoices/new',
      team: null,
    },
    dismiss: fixtureAction,
  },
};

export const AUDIT_ROWS = [
  {
    at: minutes(60 * 24 * 3),
    field: 'iban',
    from: 'DE•• •••• •••• •••• 3000 00',
    to: 'DE•• •••• •••• •••• 4500 00',
  },
  { at: minutes(60 * 24 * 40), field: 'bic', from: '–', to: 'MUSTDEFF***' },
] as const;

const BILLING_ACTIONS = { checkout: fixtureAction, portal: fixtureAction };

/** Free, with the invoices of the month used up. */
export const BILLING_FREE: Omit<BillingViewProps, 'locale'> = {
  notice: null,
  plan: 'free',
  subscription: null,
  usage: { invoices: 5, seats: 2, aiMicros: 120_000, aiCapMicros: 200_000 },
  canManage: true,
  available: true,
  hasCustomer: false,
  live: false,
  actions: BILLING_ACTIONS,
};

/** Pro, cancelled to the end of the period. */
export const BILLING_PRO: Omit<BillingViewProps, 'locale'> = {
  notice: null,
  plan: 'pro',
  subscription: {
    status: 'active',
    currentPeriodEnd: new Date('2027-01-21T09:00:00Z'),
    cancelAt: new Date('2027-01-21T09:00:00Z'),
    graceEndsAt: null,
  },
  usage: { invoices: 42, seats: 6, aiMicros: 310_000, aiCapMicros: 1_000_000 },
  canManage: true,
  available: true,
  hasCustomer: true,
  live: true,
  actions: BILLING_ACTIONS,
};

export const CUSTOMER_ROWS = [
  {
    id: '00000000-0000-4000-8000-000000000101',
    name: 'Café Beispiel GmbH',
    postalCode: '93049',
    city: 'Regensburg',
    vatId: 'DE987654328',
    defaultFormat: 'zugferd',
  },
  {
    id: '00000000-0000-4000-8000-000000000102',
    name: 'Stadt Beispielhausen',
    postalCode: '93047',
    city: 'Regensburg',
    vatId: null,
    defaultFormat: 'xrechnung',
  },
] as const;

export const CUSTOMER_FORM_VALUES: CustomerValues = {
  ...EMPTY_CUSTOMER,
  name: 'Stadt Beispielhausen',
  street: 'Rathausplatz 1',
  postalCode: '93047',
  city: 'Regensburg',
  email: 'rechnung@stadt-beispielhausen.example',
  referenceKind: 'leitweg',
  buyerReference: '04011000-1234512345-06',
  defaultFormat: 'xrechnung',
  paymentDays: '30',
  skontoDays1: '14',
  skontoPercent1: '2',
};
