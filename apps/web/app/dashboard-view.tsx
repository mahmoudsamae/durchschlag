import { Card, buttonClassName, Icon, type IconName } from '@durchschlag/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { PageFrame, PageHeader } from './components/page-header';
import styles from './dashboard.module.css';
import { Money } from './money';

// The signed-in start page (ADR-0018) as one view. Plain props in, so the page and the /styleguide/pages
// fixtures render the same component.

export interface DashboardProps {
  readonly stats: {
    /** Finalized invoices (380) of the month; corrections are counted apart. */
    readonly finalizedCount: number;
    /** Finalized corrections (381) of the month. */
    readonly correctionCount: number;
    /** Revenue: invoices minus corrections. */
    readonly finalizedGrossCents: number;
    readonly inReview: number;
    readonly validationFailed: number;
    readonly avgMinutes: number | null;
  };
  readonly activity: ReadonlyArray<{
    readonly seq: number;
    /** The audit action, e.g. "invoice.finalized". */
    readonly action: string;
    readonly atMs: number;
  }>;
  readonly hasMasterData: boolean;
  readonly uploadHref: string | null;
  readonly locale: 'de' | 'en';
  /** "Now" in milliseconds, for the relative times (a parameter, so tests and fixtures are stable). */
  readonly nowMs: number;
}

const ICON_BY_AREA: Readonly<Record<string, IconName>> = {
  review: 'check',
  validation: 'approved',
  invoice: 'invoice',
  artifacts: 'document',
  artifact: 'download',
  export: 'export',
  member: 'users',
  masterdata: 'building',
  range: 'settings',
};

const UNITS: ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number]> = [
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
];

export function relativeTime(atMs: number, nowMs: number, locale: string): string {
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const diff = atMs - nowMs;
  if (Math.abs(diff) < 60_000) return format.format(0, 'second');
  const [unit, size] = UNITS.find(([, ms]) => Math.abs(diff) >= ms) ?? ['minute', 60_000];
  return format.format(Math.trunc(diff / size), unit);
}

export function DashboardView({
  stats,
  activity,
  hasMasterData,
  uploadHref,
  locale,
  nowMs,
}: DashboardProps) {
  const t = useTranslations('dashboard');
  const tAudit = useTranslations('invoice.audit');
  const absolute = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <PageFrame width="wide">
      <PageHeader
        kicker={t('kicker')}
        title={t('title')}
        intro={t('intro')}
        actions={
          <>
            <Link href="/invoices" className={buttonClassName({ variant: 'secondary' })}>
              {t('openList')}
            </Link>
            {uploadHref ? (
              <Link href={uploadHref} className={buttonClassName()} data-tour="upload">
                <Icon name="upload" size="sm" />
                {t('upload')}
              </Link>
            ) : null}
          </>
        }
      />

      {hasMasterData ? null : (
        <Card>
          <div className={styles['hint']} role="status">
            <Icon name="info" size="md" tone="muted" />
            <p>{t('masterHint')}</p>
            <Link href="/settings/company" className={buttonClassName({ variant: 'secondary' })}>
              {t('masterLink')}
            </Link>
          </div>
        </Card>
      )}

      <section aria-label={t('kpiLabel')} className={styles['grid']}>
        <Card title={t('finalized')}>
          {/* Revenue is the figure (corrections are subtracted in SQL); the count says what it is made of. */}
          <p className={styles['statMoney']}>
            <Money value={stats.finalizedGrossCents} />
          </p>
          <p className={styles['count']}>
            {[
              t('countInvoices', { count: stats.finalizedCount }),
              ...(stats.correctionCount > 0
                ? [t('countCorrections', { count: stats.correctionCount })]
                : []),
            ].join(', ')}
          </p>
        </Card>
        <Card title={t('inReview')}>
          <p className={styles['stat']}>{stats.inReview}</p>
        </Card>
        <Card title={t('validationFailed')}>
          <p
            className={styles['stat']}
            data-alert={stats.validationFailed > 0 ? 'true' : undefined}
          >
            {stats.validationFailed}
          </p>
        </Card>
        <Card title={t('avg')}>
          <p className={styles['avg']}>
            {stats.avgMinutes === null
              ? t('avgNone')
              : t('avgValue', { minutes: stats.avgMinutes })}
          </p>
        </Card>
      </section>

      <Card title={t('activity')}>
        {activity.length === 0 ? (
          <p className={styles['muted']}>{t('activityNone')}</p>
        ) : (
          <ol className={styles['activity']}>
            {activity.map((e) => {
              const area = e.action.split('.')[0] ?? '';
              const failed = /failed|rejected|errored|cancelled/.test(e.action);
              return (
                <li key={e.seq}>
                  <span
                    className={styles['activityIcon']}
                    data-tone={failed ? 'problem' : undefined}
                  >
                    <Icon name={failed ? 'warning' : (ICON_BY_AREA[area] ?? 'info')} size="sm" />
                  </span>
                  <span>{tAudit(e.action.replace('.', '_') as 'review_confirmed')}</span>
                  <time
                    className={styles['when']}
                    dateTime={new Date(e.atMs).toISOString()}
                    title={absolute.format(e.atMs)}
                  >
                    {relativeTime(e.atMs, nowMs, locale)}
                  </time>
                </li>
              );
            })}
          </ol>
        )}
      </Card>
    </PageFrame>
  );
}
