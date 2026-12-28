import {
  cents,
  formatCentsDe,
  PLANS,
  type PlanId,
  type SubscriptionStatus,
} from '@durchschlag/core';
import { Button, Card, Icon, Meter, Table, TableCell, TableHeaderCell } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';

import type { Notice } from '../../../lib/auth/guard';
import account from '../../account.module.css';
import { PageFrame, PageHeader } from '../../components/page-header';
import { BillingRefresh } from './billing-refresh';
import styles from './billing.module.css';

// The billing page (ADR-0019) as one view: the page fills it from the database, /styleguide/pages from fixtures.
// The test-mode banner is part of the view, so no billing page exists without it.

export interface BillingViewProps {
  readonly notice: Notice | null;
  /** The plan whose limits apply now. */
  readonly plan: PlanId;
  readonly subscription: {
    readonly status: SubscriptionStatus;
    readonly currentPeriodEnd: Date | null;
    readonly cancelAt: Date | null;
    readonly graceEndsAt: Date | null;
  } | null;
  readonly usage: {
    readonly invoices: number;
    readonly seats: number;
    readonly aiMicros: number;
    readonly aiCapMicros: number;
  };
  /** Owners buy and manage. */
  readonly canManage: boolean;
  /** Stripe is set up in this installation. */
  readonly available: boolean;
  /** There is something to manage in the portal of Stripe. */
  readonly hasCustomer: boolean;
  /** There is a subscription that is not over: it is managed, not bought again. */
  readonly live: boolean;
  /** A demo sandbox: the page is only for reading, and the invoices of the visitor have their own limit (ADR-0006). */
  readonly demo?: { readonly invoices: number; readonly limit: number } | null;
  readonly actions: {
    readonly checkout: () => Promise<void>;
    readonly portal: () => Promise<void>;
  };
  readonly locale: 'de' | 'en';
}

const GOOD: readonly Notice[] = ['checkout-done', 'checkout-cancelled'];

/** Micro-euros as whole cents. Usage only, never an amount anyone pays. */
const microsToCents = (micros: number) => cents(Math.round(micros / 10_000));

export function BillingView(props: BillingViewProps) {
  const { notice, plan, subscription, usage, canManage, available, live, demo, locale } = props;
  const invoices = demo ?? { invoices: usage.invoices, limit: PLANS[plan].invoicesPerMonth };
  const t = useTranslations('settings.billing');
  const notices = useTranslations('settings.notices');
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'Europe/Berlin' });
  const current = PLANS[plan];
  // Back from Checkout, but the message of Stripe has not been handled yet.
  const waiting = notice === 'checkout-done' && plan === 'free';

  let status = t(plan === 'free' ? 'status.free' : 'status.active');
  if (subscription?.graceEndsAt && plan !== 'free')
    status = t('status.grace', { date: date.format(subscription.graceEndsAt) });
  else if (subscription && live && plan === 'free') status = t('status.unpaid');
  else if (plan !== 'free' && subscription?.cancelAt)
    status = t('status.ending', { date: date.format(subscription.cancelAt) });
  else if (plan !== 'free' && subscription?.currentPeriodEnd)
    status = t('status.renews', { date: date.format(subscription.currentPeriodEnd) });
  else if (plan === 'free' && subscription) status = t('status.ended');

  return (
    <PageFrame width="form">
      <PageHeader kicker={t('kicker')} title={t('title')} intro={t('intro')} />
      <p className={styles['testMode']} role="note" data-testid="test-mode">
        <Icon name="info" size="sm" />
        <span>{t('testMode')}</span>
      </p>
      {notice ? (
        <p
          className={account['notice']}
          role="status"
          data-tone={GOOD.includes(notice) ? 'ok' : 'warn'}
        >
          {waiting ? t('waiting') : notices(notice)}
        </p>
      ) : null}
      <BillingRefresh active={waiting} />

      <Card title={t('planTitle')} meta={<strong>{t(`plans.${plan}`)}</strong>}>
        <div className={account['stack']}>
          <p>{status}</p>
          {canManage && !demo ? (
            <div className={account['actions']}>
              {live ? null : (
                <form action={props.actions.checkout}>
                  <Button type="submit" disabled={!available}>
                    {t('upgrade')}
                  </Button>
                </form>
              )}
              {props.hasCustomer ? (
                <form action={props.actions.portal}>
                  <Button type="submit" variant="secondary" disabled={!available}>
                    {t('manage')}
                  </Button>
                </form>
              ) : null}
            </div>
          ) : null}
          <p className={account['muted']}>
            {demo
              ? t('demo')
              : !canManage
                ? t('askOwner')
                : available
                  ? t('stepUpNote')
                  : t('unavailable')}
          </p>
        </div>
      </Card>

      <Card title={t('usageTitle')}>
        <div className={account['stack']}>
          <Meter
            label={demo ? t('usage.demoInvoices') : t('usage.invoices')}
            value={invoices.invoices}
            max={invoices.limit}
            text={t('usage.of', { used: invoices.invoices, limit: invoices.limit })}
          />
          <Meter
            label={t('usage.seats')}
            value={usage.seats}
            max={current.seats}
            text={t('usage.of', { used: usage.seats, limit: current.seats })}
          />
          {demo ? null : (
            <Meter
              label={t('usage.ai')}
              value={usage.aiMicros}
              max={usage.aiCapMicros}
              text={t('usage.ofMoney', {
                used: formatCentsDe(microsToCents(usage.aiMicros)),
                limit: formatCentsDe(microsToCents(usage.aiCapMicros)),
              })}
            />
          )}
          <p className={account['muted']}>{t(demo ? 'usage.demoHelp' : 'usage.help')}</p>
        </div>
      </Card>

      <Card title={t('compareTitle')} padding="none">
        <Table aria-label={t('compareTitle')}>
          <thead>
            <tr>
              <TableHeaderCell>{t('compare.feature')}</TableHeaderCell>
              <TableHeaderCell>{t('plans.free')}</TableHeaderCell>
              <TableHeaderCell>{t('plans.pro')}</TableHeaderCell>
            </tr>
          </thead>
          <tbody>
            <tr>
              <TableCell>{t('compare.price')}</TableCell>
              <TableCell>{formatCentsDe(cents(PLANS.free.priceCents))}</TableCell>
              <TableCell>{formatCentsDe(cents(PLANS.pro.priceCents))}</TableCell>
            </tr>
            <tr>
              <TableCell>{t('usage.invoices')}</TableCell>
              <TableCell>{PLANS.free.invoicesPerMonth}</TableCell>
              <TableCell>{PLANS.pro.invoicesPerMonth}</TableCell>
            </tr>
            <tr>
              <TableCell>{t('usage.seats')}</TableCell>
              <TableCell>{PLANS.free.seats}</TableCell>
              <TableCell>{PLANS.pro.seats}</TableCell>
            </tr>
            <tr>
              <TableCell>{t('usage.ai')}</TableCell>
              <TableCell>{formatCentsDe(microsToCents(PLANS.free.aiBudgetMicros))}</TableCell>
              <TableCell>{formatCentsDe(microsToCents(PLANS.pro.aiBudgetMicros))}</TableCell>
            </tr>
            <tr>
              <TableCell>{t('compare.archive')}</TableCell>
              <TableCell>{t('compare.always')}</TableCell>
              <TableCell>{t('compare.always')}</TableCell>
            </tr>
          </tbody>
        </Table>
      </Card>
      <p className={account['muted']}>{t('archiveNote')}</p>
    </PageFrame>
  );
}
