import { can } from '@durchschlag/core';
import { getMasterData, paymentAudit } from '@durchschlag/db';
import { Card } from '@durchschlag/ui';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { inTenant, requireMember } from '../../../lib/auth/context';
import { parseNotice } from '../../../lib/auth/guard';
import { valuesOf } from '../../../lib/settings/company-form';
import styles from '../../account.module.css';
import { CompanyForm } from './company-form';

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
    <div className={styles['page']}>
      <header className={styles['masthead']}>
        <p className={styles['kicker']}>{t('kicker')}</p>
        <h1 className={styles['title']}>{t('title')}</h1>
        <p className={styles['intro']}>{t('intro')}</p>
      </header>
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
            <div className={styles['scroll']}>
              <table className={styles['table']}>
                <thead>
                  <tr>
                    <th scope="col">{t('audit.at')}</th>
                    <th scope="col">{t('audit.field')}</th>
                    <th scope="col">{t('audit.from')}</th>
                    <th scope="col">{t('audit.to')}</th>
                  </tr>
                </thead>
                <tbody>
                  {audit.map((entry, index) => (
                    <tr key={index}>
                      <td>{when.format(entry.at)}</td>
                      <td>{entry.field.toUpperCase()}</td>
                      <td className={styles['mono']}>{entry.oldMasked ?? '–'}</td>
                      <td className={styles['mono']}>{entry.newMasked ?? '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}
    </div>
  );
}
