import { can } from '@durchschlag/core';
import {
  dashboardStats,
  demoSandbox,
  getMasterData,
  listRecentAudit,
  onboardingState,
  tourDone,
} from '@durchschlag/db';
import { buttonClassName, Icon } from '@durchschlag/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';

import { authorize, inTenant } from '../lib/auth/context';
import { uploadsEnabled } from '../lib/intake/config';
import { TourAutoStart } from './components/tour/tour';
import { processingTime } from './activity';
import { DashboardView } from './dashboard-view';
import { onboardingOpen } from './onboarding-card';
import { dismissChecklistAction } from './onboarding/actions';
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
    const { member } = access;
    const uploadHref =
      uploadsEnabled(process.env, member.kind) && can(member.role, 'upload.create')
        ? '/invoices/new'
        : null;
    const owner = can(member.role, 'masterData.write');
    const view = await inTenant(member, async (tx) => ({
      stats: await dashboardStats(tx),
      activity: await listRecentAudit(tx, 40),
      master: await getMasterData(tx),
      // Real companies only, and only people who can work in them.
      onboarding:
        member.kind === 'user' && can(member.role, 'invoice.write')
          ? await onboardingState(tx)
          : null,
      tour: {
        done: await tourDone(tx),
        // In a sandbox only when the example data is there: the tour points at it.
        ready: member.kind !== 'demo' || (await demoSandbox(tx))?.seedState === 'ready',
      },
    }));
    return (
      <>
        {view.tour.done || !view.tour.ready ? null : <TourAutoStart person={member.userId} />}
        <DashboardView
          stats={{
            finalizedCount: view.stats.finalizedCount,
            correctionCount: view.stats.correctionCount,
            finalizedGrossCents: view.stats.finalizedGrossCents,
            inReview: view.stats.inReview,
            validationFailed: view.stats.validationFailed,
            processing: processingTime(
              view.stats.processedCount,
              view.stats.avgUploadToFinalizedMs,
            ),
          }}
          activity={view.activity.map((e) => ({ seq: e.seq, action: e.action, atMs: e.atMs }))}
          hasMasterData={view.master !== null}
          onboarding={
            view.onboarding && onboardingOpen(view.onboarding)
              ? {
                  state: view.onboarding,
                  links: {
                    masterData: owner ? '/settings/company' : null,
                    numbers: owner ? '/settings/numbers' : null,
                    customer: can(member.role, 'customer.write') ? '/customers' : null,
                    finalized: uploadHref ?? '/invoices',
                    team: can(member.role, 'team.manage') ? '/settings/team' : null,
                  },
                  dismiss: dismissChecklistAction,
                }
              : null
          }
          uploadHref={uploadHref}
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
