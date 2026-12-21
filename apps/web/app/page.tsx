import { can } from '@durchschlag/core';
import { dashboardStats, getMasterData, listRecentAudit } from '@durchschlag/db';
import { Icon } from '@durchschlag/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';

import { authorize, inTenant } from '../lib/auth/context';
import { uploadsEnabled } from '../lib/intake/config';
import { DEMO_CASES } from '../lib/review/demo';
import { DashboardView } from './dashboard-view';
import styles from './home.module.css';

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
    const locale = (await getLocale()) === 'en' ? 'en' : 'de';
    const view = await inTenant(access.member, async (tx) => ({
      stats: await dashboardStats(tx),
      activity: await listRecentAudit(tx, 12),
      master: await getMasterData(tx),
    }));
    return (
      <DashboardView
        stats={{
          finalizedCount: view.stats.finalizedCount,
          correctionCount: view.stats.correctionCount,
          finalizedGrossCents: view.stats.finalizedGrossCents,
          inReview: view.stats.inReview,
          validationFailed: view.stats.validationFailed,
          avgMinutes:
            view.stats.avgUploadToFinalizedMs === null
              ? null
              : Math.round(view.stats.avgUploadToFinalizedMs / 60_000),
        }}
        activity={view.activity.map((e) => ({ seq: e.seq, action: e.action, atMs: e.atMs }))}
        hasMasterData={view.master !== null}
        uploadHref={
          uploadsEnabled(process.env) && can(access.member.role, 'upload.create')
            ? '/invoices/new'
            : null
        }
        locale={locale}
        nowMs={Date.now()}
      />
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
