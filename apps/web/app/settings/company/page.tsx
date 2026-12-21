import { can } from '@durchschlag/core';
import { getMasterData, paymentAudit } from '@durchschlag/db';
import { Card, Table, TableCell, TableHeaderCell } from '@durchschlag/ui';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { inTenant, requireMember } from '../../../lib/auth/context';
import { parseNotice } from '../../../lib/auth/guard';
import { valuesOf } from '../../../lib/settings/company-form';
import styles from '../../account.module.css';
import { CompanyForm } from './company-form';
import { PageFrame, PageHeader } from '../../components/page-header';

// Company master data (ADR-0016): the only source of seller identity and payment details. Every role of the company
// reads it; only owners change it (the action and the database both check). The IBAN history is for owners.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.company');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

export default async function CompanyPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getTranslations('settings.company');
  const notices = await getTranslations('settings.notices');
  const locale = await getLocale();
  const member = await requireMember('masterData.read');
  const editable = can(member.role, 'masterData.write');
  const notice = parseNotice((await searchParams)['notice']);

  const { master, audit } = await inTenant(member, async (tx) => ({
    master: await getMasterData(tx),
    audit: editable ? await paymentAudit(tx) : [],
  }));
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <PageFrame width="form">
      <PageHeader kicker={t('kicker')} title={t('title')} intro={t('intro')} />
      {notice ? (
        <p
          className={styles['notice']}
          role="status"
          data-tone={notice === 'saved' ? 'ok' : 'warn'}
        >
          {notices(notice)}
        </p>
      ) : null}
      {master === null ? <p className={styles['muted']}>{t('empty')}</p> : null}
      <CompanyForm initial={valuesOf(master)} editable={editable} />
      {editable ? (
        <Card title={t('audit.title')}>
          {audit.length === 0 ? (
            <p className={styles['muted']}>{t('audit.none')}</p>
          ) : (
            <Table aria-label={t('audit.title')}>
              <thead>
                <tr>
                  <TableHeaderCell>{t('audit.at')}</TableHeaderCell>
                  <TableHeaderCell>{t('audit.field')}</TableHeaderCell>
                  <TableHeaderCell>{t('audit.from')}</TableHeaderCell>
                  <TableHeaderCell>{t('audit.to')}</TableHeaderCell>
                </tr>
              </thead>
              <tbody>
                {audit.map((entry, index) => (
                  <tr key={index}>
                    <TableCell>{when.format(entry.at)}</TableCell>
                    <TableCell>{entry.field.toUpperCase()}</TableCell>
                    <TableCell className={styles['mono']}>{entry.oldMasked ?? '–'}</TableCell>
                    <TableCell className={styles['mono']}>{entry.newMasked ?? '–'}</TableCell>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      ) : null}
    </PageFrame>
  );
}
