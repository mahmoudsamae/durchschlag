import { formatCentsDe, cents } from '@durchschlag/core';
import { dashboardStats, getMasterData, listRecentAudit } from '@durchschlag/db';
import { Card, Icon } from '@durchschlag/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';

import { authorize, inTenant } from '../lib/auth/context';
import { DEMO_CASES } from '../lib/review/demo';
import styles from './home.module.css';
import dash from './dashboard.module.css';

export async function generateMetadata(): Promise<Metadata> {
  const access = await authorize('invoice.read');
  if (access.ok) {
    const t = await getTranslations('dashboard');
    return { title: t('metaTitle'), robots: { index: false, follow: false } };
  }
  const t = await getTranslations('home');
  return { title: t('metaTitle') };
}

export default async function Page() {
  const access = await authorize('invoice.read');
  if (access.ok) {
    const t = await getTranslations('dashboard');
    const tInvoice = await getTranslations('invoice');
    const locale = (await getLocale()) === 'en' ? 'en' : 'de';
    const view = await inTenant(access.member, async (tx) => ({
      stats: await dashboardStats(tx),
      activity: await listRecentAudit(tx, 12),
      master: await getMasterData(tx),
    }));
    const when = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
    const avg =
      view.stats.avgUploadToFinalizedMs === null
        ? t('avgNone')
        : t('avgValue', { minutes: Math.round(view.stats.avgUploadToFinalizedMs / 60_000) });
    return (
      <div className={dash['page']}>
        <header className={dash['masthead']}>
          <p className={dash['kicker']}>{t('kicker')}</p>
          <h1 className={dash['title']}>{t('title')}</h1>
          <p className={dash['intro']}>{t('intro')}</p>
        </header>
        {view.master ? null : (
          <p className={dash['hint']} role="status">
            {t('masterHint')} <Link href="/settings/company">{t('masterLink')}</Link>
          </p>
        )}
        <div className={dash['grid']}>
          <Card title={t('finalized')}>
            <p className={dash['stat']}>{view.stats.finalizedCount}</p>
            <p>{formatCentsDe(cents(view.stats.finalizedGrossCents))} €</p>
          </Card>
          <Card title={t('inReview')}>
            <p className={dash['stat']}>{view.stats.inReview}</p>
          </Card>
          <Card title={t('validationFailed')}>
            <p className={dash['stat']}>{view.stats.validationFailed}</p>
          </Card>
          <Card title={t('avg')}>
            <p>{avg}</p>
          </Card>
        </div>
        <p>
          <Link href="/invoices">{t('openList')}</Link>
        </p>
        <Card title={t('activity')}>
          {view.activity.length === 0 ? (
            <p>{t('activityNone')}</p>
          ) : (
            <ol className={dash['activity']}>
              {view.activity.map((e) => (
                <li key={e.seq}>
                  <span>
                    {tInvoice(`audit.${e.action.replace('.', '_')}` as 'audit.review_confirmed')}
                  </span>
                  <span className={dash['when']}>{when.format(e.atMs)}</span>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>
    );
  }

  const t = await getTranslations('home');
  return (
    <div className={styles['page']}>
      <p className={styles['kicker']}>{t('kicker')}</p>
      <h1 className={styles['title']}>{t('title')}</h1>
      <p className={styles['intro']}>{t('intro')}</p>
      <ul className={styles['demos']}>
        {DEMO_CASES.map((demo) => (
          <li key={demo.id}>
            <Link href={`/demo/review/${demo.id}`} className={styles['demo']}>
              <span className={styles['demoIcon']}>
                <Icon name="invoice" size="md" />
              </span>
              <span className={styles['demoName']}>{demo.master.seller.name}</span>
              <span className={styles['demoAction']}>
                {t('open')}
                <Icon name="arrowRight" size="sm" />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
