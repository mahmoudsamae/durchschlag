import { can, germanToday } from '@durchschlag/core';
import { getNumberRanges, onboardingState, rangePrefix } from '@durchschlag/db';
import { Button, Card, Icon } from '@durchschlag/ui';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { inTenant, requireMember } from '../../../lib/auth/context';
import styles from '../../account.module.css';
import { confirmNumbersAction } from './actions';
import { PrefixForm, StartForm } from './numbers-form';
import { PageFrame, PageHeader } from '../../components/page-header';

// Number ranges (ADR-0005, ADR-0017): invoices and corrections each have a prefix and a counter per year. Every role
// may read; owners change them, and only while the year has no number of that range yet.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.numbers');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

const KINDS = ['380', '381'] as const;

export default async function NumbersPage() {
  const t = await getTranslations('settings.numbers');
  const member = await requireMember('masterData.read');
  const editable = can(member.role, 'masterData.write');
  const year = Number(germanToday().slice(0, 4));

  const data = await inTenant(member, async (tx) => {
    const ranges = await getNumberRanges(tx);
    const prefixes = await Promise.all(KINDS.map((k) => rangePrefix(tx, k, year)));
    const { numbers } = await onboardingState(tx);
    return { ranges, prefixes, checked: numbers };
  });

  return (
    <PageFrame width="form">
      <PageHeader kicker={t('kicker')} title={t('title')} intro={t('intro')} />
      {KINDS.map((kind, i) => {
        const counters = data.ranges.counters.filter((c) => c.kind === kind);
        const issuedThisYear = counters.find((c) => c.year === year);
        const start = data.ranges.starts.find((s) => s.kind === kind && s.year === year);
        const prefix = data.prefixes[i] ?? '';
        // A prefix change applies from the first year without numbers: this year, or next year once it has some.
        const fromYear = issuedThisYear ? year + 1 : year;
        return (
          <Card key={kind} title={t(`kind.${kind}`)}>
            <div className={styles['stack']}>
              <p className={styles['muted']}>
                {issuedThisYear
                  ? t('last', {
                      year,
                      number: `${prefix}-${String(year)}-${String(issuedThisYear.lastNumber).padStart(4, '0')}`,
                    })
                  : t('noneYet', { year })}
              </p>
              {issuedThisYear ? (
                <p className={styles['muted']}>{t('prefixLocked', { year })}</p>
              ) : null}
              <PrefixForm kind={kind} prefix={prefix} fromYear={fromYear} editable={editable} />
              <StartForm
                kind={kind}
                year={year}
                first={start?.firstNumber ?? 1}
                locked={issuedThisYear !== undefined}
                editable={editable}
              />
            </div>
          </Card>
        );
      })}
      {data.checked ? (
        <p className={styles['notice']} data-tone="ok" data-testid="numbers-checked">
          {t('checked')}
        </p>
      ) : editable ? (
        <form action={confirmNumbersAction} className={styles['actions']}>
          <Button type="submit" variant="secondary" icon={<Icon name="check" size="sm" />}>
            {t('confirm')}
          </Button>
          <p className={styles['muted']}>{t('confirmHelp')}</p>
        </form>
      ) : null}
    </PageFrame>
  );
}
