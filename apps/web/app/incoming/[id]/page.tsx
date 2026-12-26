import { can, INCOMING_MAX_XML_BYTES } from '@durchschlag/core';
import {
  getIncoming,
  latestIncomingValidation,
  listIncomingAudit,
  listIncomingRepeats,
} from '@durchschlag/db';
import { decodeXml } from '@durchschlag/einvoice';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';

import { inTenant, requireMember } from '../../../lib/auth/context';
import { incomingViewData } from '../../../lib/incoming/view';
import { incomingXmlLines } from '../../../lib/incoming/xml-lines';
import { intakeStorage } from '../../../lib/intake/server';
import { AwaitVerdict, RecordViewed } from './incoming-actions';
import { IncomingView } from './incoming-view';

// The page of one received invoice (ADR-0021). Every role reads it; the buttons follow the role, and the server
// actions check it again. The XML shown is the stored one.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('incoming.detail');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export default async function IncomingInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const locale = (await getLocale()) === 'en' ? 'en' : 'de';
  const member = await requireMember('incoming.read');
  if (!UUID.test(id)) notFound();

  const found = await inTenant(member, async (tx) => {
    const record = await getIncoming(tx, id);
    if (!record) return null;
    return {
      record,
      repeats: await listIncomingRepeats(tx, id),
      validation: await latestIncomingValidation(tx, id),
      timeline: await listIncomingAudit(tx, id, 30),
    };
  });
  if (!found) notFound();

  const bytes = await intakeStorage().read(found.record.xmlStorageKey, INCOMING_MAX_XML_BYTES);
  const text = bytes ? decodeXml(bytes) : null;
  const data = incomingViewData({
    ...found,
    xml:
      text === null
        ? { lines: [], truncated: false }
        : incomingXmlLines(text, found.record.content.sources),
    locale,
  });

  return (
    <>
      <RecordViewed id={id} />
      <AwaitVerdict verdict={data.verdict} />
      <IncomingView
        data={data}
        canWrite={can(member.role, 'incoming.write')}
        canExport={can(member.role, 'incoming.export')}
      />
    </>
  );
}
