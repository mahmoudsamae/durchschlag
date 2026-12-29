'use client';

import type { IncomingWarning } from '@durchschlag/core';
import { Card, type DateLocale, formatDateText, Icon } from '@durchschlag/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

import type { IncomingViewData } from '../../../lib/incoming/view';
import { incomingFieldLabel } from '../../../lib/incoming/field-label';
import { scrollToXmlField, XmlCode, XrayNote, XraySlider } from '../../components/xray';
import { StatusBadge, VerdictBadge } from '../badges';
import styles from '../incoming.module.css';
import { amount, money } from '../money';
import { IncomingActions } from './incoming-actions';
import { ReadableInvoice } from './readable-invoice';

// One received invoice (ADR-0021): what to watch out for, when to pay, the invoice beside its XML, what the check
// found and what happened to it. Plain data in, so the page and the fixture pages render the same view.

export interface IncomingViewProps {
  readonly data: IncomingViewData;
  readonly canWrite: boolean;
  readonly canExport: boolean;
}

export function IncomingView({ data, canWrite, canExport }: IncomingViewProps) {
  const t = useTranslations('incoming.detail');
  const tWarn = useTranslations('incoming.warnings');
  const tXray = useTranslations('incoming.xray');
  const tField = useTranslations('incoming.field');
  const tGroup = useTranslations('incoming.fieldGroup');
  const locale: DateLocale = useLocale() === 'en' ? 'en' : 'de';
  const [linked, setLinked] = useState<string | undefined>(undefined);
  const pane = useRef<HTMLDivElement>(null);
  const { invoice } = data;

  const date = (iso: string | null) => (iso === null ? '—' : formatDateText(iso, locale));
  // The same text on the server and in the browser: a fixed zone, the one the company lives in.
  const when = new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'de-DE', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Europe/Berlin',
  });

  useEffect(() => {
    if (linked !== undefined) scrollToXmlField(pane.current, linked);
  }, [linked]);

  const bank = data.warnings.find((w) => w.code === 'bank_changed');
  const incomplete = data.warnings.some((w) => w.code === 'profile_incomplete');
  const others = data.warnings.filter(
    (w) => w.code !== 'bank_changed' && w.code !== 'profile_incomplete',
  );
  const warningText = (w: IncomingWarning) =>
    tWarn(w.code as 'iban_invalid', {
      value: Object.values(w.detail ?? {}).join(', '),
    });
  const fieldName = (path: string): string => {
    const { field, group, n } = incomingFieldLabel(path);
    const label = field === null ? path : tField(field);
    return group === null ? label : tGroup(group, { n, label });
  };
  const problems = [
    ...data.totals.differences.map((d) =>
      t('difference', {
        field: fieldName(d.field),
        printed: amount(d.printed, invoice.currency),
        computed: amount(d.computed, invoice.currency),
      }),
    ),
    ...invoice.problems.map((p) => t(`problem.${p.code}`, { field: fieldName(p.field) })),
  ];

  return (
    <div className={styles['page']}>
      <header className={styles['masthead']}>
        <p className={styles['kicker']}>{t('kicker')}</p>
        <h1 className={styles['title']}>{invoice.seller.name ?? t('noSeller')}</h1>
        <p className={styles['intro']}>
          {t(invoice.creditNote ? 'creditNote' : 'invoice', { number: invoice.number ?? '—' })} ·{' '}
          {t('receivedAt', { at: when.format(data.receivedAtMs) })}
        </p>
        <div className={styles['badges']}>
          <VerdictBadge verdict={data.verdict} />
          <StatusBadge status={data.status} />
        </div>
      </header>

      {bank ? (
        <div
          className={styles['alarm']}
          role="alert"
          data-testid="bank-warning"
          data-tour="bank-warning"
        >
          <Icon name="warning" size="lg" />
          <div>
            <p className={styles['alarmTitle']}>{tWarn('bank_changed')}</p>
            <p>
              {tWarn('bankDetail', {
                previous: bank.detail?.['previous'] ?? '—',
                current: bank.detail?.['current'] ?? '—',
              })}
            </p>
            {data.bankConfirmed ? <p>{tWarn('bankConfirmed')}</p> : null}
          </div>
        </div>
      ) : null}
      {incomplete ? (
        <div className={styles['alarm']} role="alert" data-testid="profile-warning">
          <Icon name="warning" size="lg" />
          <p className={styles['alarmTitle']}>{tWarn('profile_incomplete')}</p>
        </div>
      ) : null}
      {data.repeats.length > 0 ? (
        <div className={styles['alarm']} role="alert">
          <Icon name="warning" size="lg" />
          <div>
            <p className={styles['alarmTitle']}>{tWarn('repeatTitle')}</p>
            {data.repeats.map((repeat, i) => (
              <p key={i}>
                {tWarn('repeat', {
                  at: when.format(repeat.atMs),
                  what: repeat.differences.map((d) => tWarn(`differs.${d}`)).join(', '),
                })}
                {repeat.otherIban === null
                  ? null
                  : ` ${tWarn('otherIban', { iban: repeat.otherIban })}`}
              </p>
            ))}
          </div>
        </div>
      ) : null}
      {others.length > 0 || data.activeContent ? (
        <ul className={styles['warnings']}>
          {others.map((w, i) => (
            <li key={`${w.code}-${String(i)}`}>
              <Icon name="info" size="sm" />
              {warningText(w)}
            </li>
          ))}
          {data.activeContent ? (
            <li>
              <Icon name="info" size="sm" />
              {tWarn('activeContent')}
            </li>
          ) : null}
        </ul>
      ) : null}

      <dl className={styles['key']}>
        <div>
          <dt>{t('payable')}</dt>
          <dd>{amount(invoice.totals.payable, invoice.currency)}</dd>
        </div>
        <div>
          <dt>{t('dueDate')}</dt>
          <dd>{date(invoice.dueDate)}</dd>
        </div>
        {data.skonto.map((s, i) => (
          <div key={i}>
            <dt>{t('skonto', { percent: s.percent.replace(/\.00$/, '').replace('.', ',') })}</dt>
            <dd>
              {s.until === null ? t('skontoDays', { days: s.days }) : date(s.until)}
              <span className={styles['sub']}>
                {s.cents === null
                  ? null
                  : t('skontoSaves', { amount: money(s.cents, invoice.currency) })}
              </span>
            </dd>
          </div>
        ))}
      </dl>

      <IncomingActions
        id={data.id}
        status={data.status}
        verdict={data.verdict}
        bankToConfirm={bank !== undefined && !data.bankConfirmed}
        hasReport={data.hasReport}
        isPdf={data.isPdf}
        canWrite={canWrite}
        canExport={canExport}
      />

      <Card title={t('validationTitle')} meta={<VerdictBadge verdict={data.verdict} />}>
        <p>{t(`verdictText.${data.verdict}`)}</p>
        {data.findings.length > 0 ? (
          <ul className={styles['findings']} data-testid="incoming-findings">
            {data.findings.map((f, i) => (
              <li key={`${f.ruleId}-${String(i)}`} data-level={f.level}>
                <span className={styles['rule']}>{f.ruleId}</span> {f.text ?? f.technical}
              </li>
            ))}
          </ul>
        ) : null}
        {problems.length > 0 ? (
          <>
            <h3 className={styles['subTitle']}>{t('recomputed')}</h3>
            <ul className={styles['findings']}>
              {problems.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          </>
        ) : null}
        {data.profile === null ? null : (
          <p className={styles['sub']}>
            {t('profile', { syntax: invoice.syntax.toUpperCase(), profile: data.profile })}
          </p>
        )}
      </Card>

      <Card title={t('documentTitle')}>
        {data.isPdf ? <p className={styles['notice']}>{t('xmlCounts')}</p> : null}
        <XraySlider
          label={tXray('label')}
          hint={tXray('hint')}
          region={tXray('region')}
          valueText={(share) => tXray('valueText', { xml: share })}
          paneRef={pane}
          pane={
            <>
              <XrayNote>{data.xml.truncated ? tXray('truncated') : tXray('note')}</XrayNote>
              <XmlCode
                lines={data.xml.lines}
                linked={linked}
                onHover={setLinked}
                onPick={setLinked}
              />
            </>
          }
        >
          <ReadableInvoice invoice={invoice} locale={locale} linked={linked} onHover={setLinked} />
        </XraySlider>
      </Card>

      <Card title={t('timelineTitle')}>
        <ol className={styles['timeline']} data-testid="timeline">
          {data.timeline.map((e) => (
            <li key={e.seq}>
              <span>{t(`audit.${e.action.replace('.', '_')}` as 'audit.incoming_received')}</span>
              <span className={styles['sub']}>
                {when.format(e.atMs)} · {t(`actor.${e.actorKind}`)}
              </span>
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}
