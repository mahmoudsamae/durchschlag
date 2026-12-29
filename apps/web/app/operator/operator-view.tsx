import type { OpsMetrics, QueueHealth } from '@durchschlag/db';
import { Card, Table, TableCell, TableHeaderCell } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';

import { PageFrame, PageHeader } from '../components/page-header';
import styles from '../dashboard.module.css';

// The figures of the installation (ADR-0022) as one view: the page fills it from the database, /styleguide/pages from
// fixtures. Counts, codes and durations only; there is no company, person or document in the data it gets.

export interface OperatorViewProps {
  readonly metrics: OpsMetrics;
  readonly queue: QueueHealth;
  readonly maxSandboxes: number;
  readonly locale: 'de' | 'en';
}

const STATES = ['queued', 'running', 'failed', 'dead', 'done'] as const;

/** Micro-euros with four decimals, cut off, on the digits: one AI call costs a fraction of a cent. */
export function euroFromMicros(micros: number, locale: 'de' | 'en'): string {
  const digits = String(micros).padStart(7, '0');
  const whole = digits.slice(0, -6);
  const part = digits.slice(-6, -2);
  return locale === 'de' ? `${whole},${part} €` : `€${whole}.${part}`;
}

export function OperatorView({ metrics, queue, maxSandboxes, locale }: OperatorViewProps) {
  const t = useTranslations('operator');
  const number = new Intl.NumberFormat(locale);
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' });
  const types = [...new Set(metrics.counts.map((c) => c.type))];
  const countOf = (type: string, status: string) =>
    metrics.counts.find((c) => c.type === type && c.status === status)?.jobs ?? 0;

  return (
    <PageFrame width="wide">
      <PageHeader kicker={t('kicker')} title={t('title')} intro={t('intro')} />

      <section aria-label={t('now')} className={styles['grid']}>
        <Card title={t('waiting')}>
          <p className={styles['stat']}>{number.format(queue.waiting)}</p>
        </Card>
        <Card title={t('oldest')}>
          <p className={styles['stat']}>{t('seconds', { seconds: queue.oldestSeconds })}</p>
        </Card>
        <Card title={t('ai')}>
          <p className={styles['statMoney']}>{euroFromMicros(metrics.aiSpentMicros, locale)}</p>
          <p className={styles['count']}>
            {t('aiReserved', { amount: euroFromMicros(metrics.aiReservedMicros, locale) })}
          </p>
        </Card>
        <Card title={t('sandboxes')}>
          <p className={styles['stat']}>{number.format(metrics.liveSandboxes)}</p>
          <p className={styles['count']}>{t('sandboxesMax', { max: maxSandboxes })}</p>
        </Card>
      </section>

      <Card title={t('jobs')} data-testid="operator-jobs">
        {types.length === 0 ? (
          <p className={styles['muted']}>{t('none')}</p>
        ) : (
          <Table aria-label={t('jobs')}>
            <thead>
              <tr>
                <TableHeaderCell>{t('type')}</TableHeaderCell>
                {STATES.map((state) => (
                  <TableHeaderCell key={state} numeric>
                    {t(`state.${state}`)}
                  </TableHeaderCell>
                ))}
              </tr>
            </thead>
            <tbody>
              {types.map((type) => (
                <tr key={type}>
                  <TableCell>
                    <code>{type}</code>
                  </TableCell>
                  {STATES.map((state) => (
                    <TableCell key={state} numeric>
                      {number.format(countOf(type, state))}
                    </TableCell>
                  ))}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <Card title={t('failures')} data-testid="operator-failures">
        {metrics.failures.length === 0 ? (
          <p className={styles['muted']}>{t('failuresNone')}</p>
        ) : (
          <Table aria-label={t('failures')}>
            <thead>
              <tr>
                <TableHeaderCell>{t('type')}</TableHeaderCell>
                <TableHeaderCell>{t('stateLabel')}</TableHeaderCell>
                <TableHeaderCell>{t('code')}</TableHeaderCell>
                <TableHeaderCell numeric>{t('count')}</TableHeaderCell>
                <TableHeaderCell>{t('last')}</TableHeaderCell>
              </tr>
            </thead>
            <tbody>
              {metrics.failures.map((f) => (
                <tr key={`${f.type}-${f.status}-${f.code}`}>
                  <TableCell>
                    <code>{f.type}</code>
                  </TableCell>
                  <TableCell>{t(`state.${f.status}`)}</TableCell>
                  <TableCell>
                    <code>{f.code}</code>
                  </TableCell>
                  <TableCell numeric>{number.format(f.jobs)}</TableCell>
                  <TableCell>{when.format(f.lastAt)}</TableCell>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <Card title={t('durations')} data-testid="operator-durations">
        {metrics.durations.length === 0 ? (
          <p className={styles['muted']}>{t('none')}</p>
        ) : (
          <Table aria-label={t('durations')}>
            <thead>
              <tr>
                <TableHeaderCell>{t('type')}</TableHeaderCell>
                <TableHeaderCell numeric>{t('count')}</TableHeaderCell>
                <TableHeaderCell numeric>p50</TableHeaderCell>
                <TableHeaderCell numeric>p95</TableHeaderCell>
              </tr>
            </thead>
            <tbody>
              {metrics.durations.map((d) => (
                <tr key={d.type}>
                  <TableCell>
                    <code>{d.type}</code>
                  </TableCell>
                  <TableCell numeric>{number.format(d.jobs)}</TableCell>
                  <TableCell numeric>{number.format(d.p50Ms)} ms</TableCell>
                  <TableCell numeric>{number.format(d.p95Ms)} ms</TableCell>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </PageFrame>
  );
}
