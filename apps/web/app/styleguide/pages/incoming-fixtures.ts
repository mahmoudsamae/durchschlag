import { type IncomingWarning } from '@durchschlag/core';
import { parseIncomingXml, readIncomingInvoice } from '@durchschlag/einvoice';

import { incomingRuleText } from '../../../lib/incoming/rule-texts';
import { skontoViews, type IncomingViewData } from '../../../lib/incoming/view';
import { incomingXmlLines } from '../../../lib/incoming/xml-lines';
import type { IncomingListProps } from '../../incoming/incoming-list';
import { INCOMING_XML } from './incoming-xml';

// Fictitious received invoices for /styleguide/pages: the real reader runs on a fictitious XML, so the fixtures
// cannot drift from what the app shows.

const RECEIVED = Date.UTC(2026, 11, 8, 8, 15);

export const INCOMING_ROWS: IncomingListProps['rows'] = [
  {
    id: 'i1',
    seller: 'Mehlwerk Nord GmbH',
    number: 'MW-2026-0431',
    date: '2026-12-18',
    dueDate: '2027-01-01',
    skontoDate: '2026-12-25',
    currency: 'EUR',
    payableCents: 63_751,
    status: 'received',
    verdict: 'valid',
    bankWarning: true,
  },
  {
    id: 'i2',
    seller: 'Mehlwerk Nord GmbH',
    number: 'MW-2026-0417',
    date: '2026-12-07',
    dueDate: '2026-12-21',
    skontoDate: '2026-12-14',
    currency: 'EUR',
    payableCents: 63_751,
    status: 'paid',
    verdict: 'valid',
    bankWarning: false,
  },
  {
    id: 'i3',
    seller: 'Verpackung Beispiel KG',
    number: 'VB-9921',
    date: '2026-12-05',
    dueDate: '2026-12-19',
    skontoDate: null,
    currency: 'EUR',
    payableCents: 11_900,
    status: 'checked',
    verdict: 'invalid',
    bankWarning: false,
  },
];

function data(change: Partial<IncomingViewData>, xml = INCOMING_XML): IncomingViewData {
  const parsed = parseIncomingXml(new TextEncoder().encode(xml));
  if (!parsed.ok) throw new Error(parsed.code);
  const invoice = readIncomingInvoice(parsed);
  return {
    id: '00000000-0000-4000-8000-000000000000',
    status: 'received',
    verdict: 'valid',
    receivedAtMs: RECEIVED,
    isPdf: false,
    activeContent: false,
    profile: invoice.profile,
    invoice,
    totals: { differences: [], unchecked: [] },
    skonto: skontoViews(invoice),
    warnings: [],
    bankConfirmed: false,
    repeats: [],
    findings: [],
    hasReport: true,
    xml: incomingXmlLines(parsed.text, invoice.sources),
    timeline: [
      { seq: 3, action: 'incoming.viewed', atMs: RECEIVED + 600_000, actorKind: 'user' },
      { seq: 2, action: 'incoming.validated', atMs: RECEIVED + 4_000, actorKind: 'worker' },
      { seq: 1, action: 'incoming.received', atMs: RECEIVED + 1_000, actorKind: 'worker' },
    ],
    ...change,
  };
}

const BANK: IncomingWarning = {
  code: 'bank_changed',
  detail: { previous: 'DE89370400440532013000', current: 'DE02120300000000202051' },
};

export const incomingDetail = (): IncomingViewData => data({});

export const incomingBankWarning = (): IncomingViewData => data({ warnings: [BANK] });

/** The same invoice stating one euro more than its own totals give. */
const WRONG_PAYABLE = INCOMING_XML.replace(
  '<ram:DuePayableAmount>637.51<',
  '<ram:DuePayableAmount>638.51<',
);

export const incomingInvalid = (locale: 'de' | 'en'): IncomingViewData =>
  data(
    {
      verdict: 'invalid',
      warnings: [{ code: 'first_from_seller' }],
      totals: {
        differences: [{ field: 'totals.payable', printed: '638.51', computed: '637.51' }],
        unchecked: [],
      },
      findings: ['BR-CO-16'].map((ruleId) => ({
        ruleId,
        level: 'error',
        text: incomingRuleText(ruleId)?.[locale] ?? null,
        technical: '',
      })),
    },
    WRONG_PAYABLE,
  );
