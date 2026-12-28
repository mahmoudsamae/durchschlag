import { can, DOCUMENT_TYPES, formatCentsDe, ValidationFindingsSchema } from '@durchschlag/core';
import {
  auditHead,
  getInvoice,
  getInvoiceLinks,
  latestValidation,
  listArtifacts,
  listInvoiceAudit,
  peekNextNumber,
} from '@durchschlag/db';
import { Badge, Card } from '@durchschlag/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';

import { inTenant, requireMember } from '../../../lib/auth/context';
import { findingView } from '../../../lib/invoices/findings';
import { StateTrack } from '../../components/state-track';
import { AutoRefresh, InvoiceActions } from './invoice-actions';
import styles from './invoice.module.css';

// The invoice page (ADR-0017): where an invoice of a real company stands, what can be done with it, the files once it
// is finalized, the links between an invoice and its correction, and its timeline from the audit log. Every role of the
// company may read it; the buttons follow the role, and the server actions check it again.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('invoice');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const t = await getTranslations('invoice');
  const tStatus = await getTranslations('status');
  const tTrack = await getTranslations('track');
  const locale = (await getLocale()) === 'en' ? 'en' : 'de';
  const member = await requireMember('invoice.read');
  if (!UUID.test(id)) notFound();

  const view = await inTenant(member, async (tx) => {
    const invoice = await getInvoice(tx, id);
    if (!invoice) return null;
    return {
      invoice,
      links: await getInvoiceLinks(tx, id),
      artifacts: await listArtifacts(tx, id),
      validation: await latestValidation(tx, id),
      timeline: await listInvoiceAudit(tx, id, 30),
      head: await auditHead(tx),
      nextNumber: invoice.status === 'validated' ? await peekNextNumber(tx, id) : null,
    };
  });
  if (!view) notFound();
  const { invoice, links, artifacts, validation, timeline, head, nextNumber } = view;

  const typeName = DOCUMENT_TYPES[invoice.documentType].name[locale];
  const title = invoice.invoiceNumber ?? `${typeName} (${t('draft')})`;
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const findings = ValidationFindingsSchema.safeParse(validation?.findings ?? []);
  const rejected =
    invoice.status === 'validation_failed' && findings.success
      ? findings.data.map((f) => findingView(f, locale))
      : [];
  const working =
    invoice.status === 'extracting' ||
    invoice.status === 'reviewed' ||
    invoice.artifactsStatus === 'pending';
  const buyer = invoice.draft?.buyer.name;

  return (
    <div className={styles['page']}>
      <AutoRefresh active={working} />
      <header className={styles['masthead']}>
        <p className={styles['kicker']}>{t('kicker')}</p>
        <div className={styles['titleRow']} data-tour="number">
          <h1 className={styles['title']}>{title}</h1>
          <Badge state={invoice.status} label={tStatus(invoice.status)} />
        </div>
        <p className={styles['intro']}>{t(`intro.${invoice.status}`)}</p>
        <StateTrack
          state={invoice.status}
          previous={invoice.status === 'failed' ? (invoice.failedOrigin ?? undefined) : undefined}
          label={tTrack('label')}
        />
      </header>

      <InvoiceActions
        id={invoice.id}
        status={invoice.status}
        documentType={invoice.documentType}
        failedOrigin={invoice.failedOrigin}
        artifactsStatus={invoice.artifactsStatus}
        withXrechnung={invoice.withXrechnung}
        canWrite={can(member.role, 'invoice.write')}
        canExport={can(member.role, 'invoice.export')}
        nextNumber={nextNumber}
        artifacts={artifacts.map((a) => ({ id: a.id, kind: a.kind }))}
        hasCorrection={links.correction !== null}
        hasReissue={links.reissue !== null}
      />

      {invoice.status === 'failed' && invoice.failedOrigin === 'reviewed' ? (
        <p className={styles['notice']} data-tone="problem" role="status">
          {t('notice.validationUnavailable')}
        </p>
      ) : null}
      {invoice.artifactsStatus === 'pending' ? (
        <p className={styles['notice']} role="status">
          {t('notice.artifactsPending')}
        </p>
      ) : null}
      {invoice.artifactsStatus === 'failed' ? (
        <p className={styles['notice']} data-tone="problem" role="status">
          {t('notice.artifactsFailed', { number: invoice.invoiceNumber ?? '' })}
        </p>
      ) : null}
      {invoice.artifactsStatus === 'ready' ? (
        <p className={styles['notice']} data-tone="done" role="status">
          {t('notice.artifactsReady')}
        </p>
      ) : null}

      {rejected.length > 0 ? (
        <Card title={t('findings.title')}>
          <ul className={styles['findings']} data-testid="validation-findings">
            {rejected.map((f, i) => (
              <li key={`${f.ruleId}-${String(i)}`}>
                <span className={styles['ruleRef']}>{f.ruleId}</span>{' '}
                {f.text ?? t('findings.unknown')}
                {f.technical ? <span className={styles['technical']}> {f.technical}</span> : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Card title={t('facts.title')}>
        <dl className={styles['facts']}>
          <div>
            <dt>{t('facts.type')}</dt>
            <dd>{typeName}</dd>
          </div>
          {invoice.draft ? (
            <div>
              <dt>{t('facts.issueDate')}</dt>
              <dd>{invoice.draft.issueDate.split('-').reverse().join('.')}</dd>
            </div>
          ) : null}
          {buyer ? (
            <div>
              <dt>{t('facts.buyer')}</dt>
              <dd>{buyer}</dd>
            </div>
          ) : null}
          {invoice.totals ? (
            <div>
              <dt>{t('facts.payable')}</dt>
              <dd>{formatCentsDe(invoice.totals.payable)}</dd>
            </div>
          ) : null}
          {invoice.sellerSnapshot ? (
            <div>
              <dt>{t('facts.seller')}</dt>
              <dd>{invoice.sellerSnapshot.seller.name}</dd>
            </div>
          ) : null}
          {invoice.reviewedAt ? (
            <div>
              <dt>{t('facts.reviewed')}</dt>
              <dd>{when.format(invoice.reviewedAt)}</dd>
            </div>
          ) : null}
          {invoice.correctionReason ? (
            <div>
              <dt>{t('facts.reason')}</dt>
              <dd>{invoice.correctionReason}</dd>
            </div>
          ) : null}
        </dl>
        <nav className={styles['links']} aria-label={t('links.label')}>
          {links.corrects ? (
            <Link href={`/invoices/${links.corrects.id}`}>
              {t('links.corrects', { number: links.corrects.number ?? '' })}
            </Link>
          ) : null}
          {links.correction ? (
            <Link href={`/invoices/${links.correction.id}`}>
              {links.correction.number
                ? t('links.correction', { number: links.correction.number })
                : t('links.correctionDraft')}
            </Link>
          ) : null}
          {links.reissueOf ? (
            <Link href={`/invoices/${links.reissueOf.id}`}>
              {t('links.reissueOf', { number: links.reissueOf.number ?? '' })}
            </Link>
          ) : null}
          {links.reissue ? (
            <Link href={`/invoices/${links.reissue.id}`}>{t('links.reissue')}</Link>
          ) : null}
        </nav>
      </Card>

      <Card title={t('timeline.title')}>
        {timeline.length === 0 ? (
          <p className={styles['when']}>{t('timeline.none')}</p>
        ) : (
          <ol className={styles['timeline']} data-testid="timeline">
            {timeline.map((e) => (
              <li key={e.seq}>
                <span>{t(`audit.${e.action.replace('.', '_')}` as 'audit.review_confirmed')}</span>
                <span className={styles['when']}>
                  {when.format(e.atMs)} · {t(`actor.${e.actorKind}`)}
                </span>
              </li>
            ))}
          </ol>
        )}
        {head ? (
          <p className={styles['head']}>
            {t('timeline.head', { seq: head.seq })}
            <code className={styles['hash']} data-testid="audit-head">
              {head.hash}
            </code>
          </p>
        ) : null}
      </Card>
    </div>
  );
}
