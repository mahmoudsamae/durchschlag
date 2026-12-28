import { can } from '@durchschlag/core';
import {
  dashboardStats,
  demoSandbox,
  getMasterData,
  listRecentAudit,
  tourDone,
} from '@durchschlag/db';
import { buttonClassName, Icon } from '@durchschlag/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';

import { authorize, inTenant } from '../lib/auth/context';
import { uploadsEnabled } from '../lib/intake/config';
import { TourAutoStart } from './components/tour/tour';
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
      tour: {
        done: await tourDone(tx),
        // In a sandbox only when the example data is there: the tour points at it.
        ready: access.member.kind !== 'demo' || (await demoSandbox(tx))?.seedState === 'ready',
      },
    }));
    return (
      <>
        {view.tour.done || !view.tour.ready ? null : (
          <TourAutoStart person={access.member.userId} />
        )}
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
            uploadsEnabled(process.env, access.member.kind) &&
            can(access.member.role, 'upload.create')
              ? '/invoices/new'
              : null
          }
          locale={locale}
          nowMs={Date.now()}
        />
      </>
    );
  }

  const t = await getTranslations('home');
  return (
    <div className={styles['page']}>
      <p className={styles['kicker']}>{t('kicker')}</p>
      <h1 className={styles['title']}>{t('title')}</h1>
      <p className={styles['intro']}>{t('intro')}</p>
      <p>
        <Link href="/demo" className={buttonClassName()}>
          {t('demo')}
          <Icon name="arrowRight" size="sm" />
        </Link>
      </p>
      <p className={styles['note']}>{t('demoNote')}</p>
    </div>
  );
}
