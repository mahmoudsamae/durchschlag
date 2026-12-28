import { Card, buttonClassName, Icon, type IconName } from '@durchschlag/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { PageFrame, PageHeader } from './components/page-header';
import styles from './dashboard.module.css';
import { type ActivityEvent, groupActivity, type ProcessingTime } from './activity';
import { Money } from './money';
import { OnboardingCard, type OnboardingCardProps } from './onboarding-card';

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
    readonly processing: ProcessingTime;
  };
  /** Newest first. */
  readonly activity: readonly ActivityEvent[];
  readonly hasMasterData: boolean;
  /** The checklist of a new company; null when there is nothing left to do, in the demo, and for advisors. */
  readonly onboarding: OnboardingCardProps | null;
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

/** Lines of the event list; events of the same minute share one time. */
const ACTIVITY_LINES = 12;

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
  onboarding,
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

      {onboarding ? <OnboardingCard {...onboarding} /> : null}

      {hasMasterData || onboarding ? null : (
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
          <p className={styles['avg']} data-testid="processing-time">
            {stats.processing.kind === 'too-few'
              ? t('avgTooFew', { missing: stats.processing.missing })
              : stats.processing.kind === 'under-a-minute'
                ? t('avgUnderMinute')
                : t('avgValue', { minutes: stats.processing.minutes })}
          </p>
        </Card>
      </section>

      <Card title={t('activity')}>
        {activity.length === 0 ? (
          <p className={styles['muted']}>{t('activityNone')}</p>
        ) : (
          <ol className={styles['activity']} data-testid="activity">
            {groupActivity(activity, ACTIVITY_LINES).map((group) => (
              <li key={group.key}>
                <ul className={styles['activityEvents']}>
                  {group.items.map(({ action, count }) => {
                    const area = action.split('.')[0] ?? '';
                    const failed = /failed|rejected|errored|cancelled/.test(action);
                    return (
                      <li key={action}>
                        <span
                          className={styles['activityIcon']}
                          data-tone={failed ? 'problem' : undefined}
                        >
                          <Icon
                            name={failed ? 'warning' : (ICON_BY_AREA[area] ?? 'info')}
                            size="sm"
                          />
                        </span>
                        <span>
                          {count > 1 ? `${String(count)} × ` : ''}
                          {tAudit(action.replace('.', '_') as 'review_confirmed')}
                        </span>
                      </li>
                    );
                  })}
                </ul>
                <time
                  className={styles['when']}
                  dateTime={new Date(group.atMs).toISOString()}
                  title={absolute.format(group.atMs)}
                >
                  {relativeTime(group.atMs, nowMs, locale)}
                </time>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </PageFrame>
  );
}
