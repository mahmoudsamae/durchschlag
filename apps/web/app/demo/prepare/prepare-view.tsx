'use client';

import { buttonClassName, Card } from '@durchschlag/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { PageFrame, PageHeader } from '../../components/page-header';
import styles from '../demo.module.css';
import { useSeed } from '../use-seed';

/** `active` is false in the fixtures: they show the page without asking a server. */
export function PrepareView({ active = true }: { readonly active?: boolean }) {
  const t = useTranslations('demo.prepare');
  const { progress, failing } = useSeed(active, '/');
  const done = progress?.done ?? 0;
  const total = progress?.total ?? 1;
  return (
    <PageFrame width="form">
      <PageHeader kicker="Demo" title={t('title')} intro={t('intro')} />
      <Card title={t('card')}>
        <div className={styles['start']}>
          <progress
            className={styles['progress']}
            value={done}
            max={total}
            aria-label={t('card')}
          />
          <p role="status" className={styles['status']}>
            {failing
              ? t('retrying')
              : progress?.state === 'waiting'
                ? t('waiting')
                : progress && t('seeding', { done, total })}
          </p>
          {progress !== null && progress.state !== 'waiting' && done > 0 ? (
            <Link href="/" className={buttonClassName({ variant: 'secondary' })}>
              {t('enter')}
            </Link>
          ) : null}
          <p className={styles['note']}>{t('note')}</p>
        </div>
      </Card>
    </PageFrame>
  );
}
