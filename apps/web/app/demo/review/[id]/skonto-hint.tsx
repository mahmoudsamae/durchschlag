'use client';

import type { SkontoLevel } from '@durchschlag/core';
import { Button, Icon } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';

import { type SkontoForm, skontoForm } from '../../../../lib/review/model';
import styles from './review.module.css';

// "Skonto auf dem Original gefunden" (ADR-0021): what the rules read on the uploaded document, offered beside the
// fields. Nothing is filled in until the person takes it, and the usual checks then apply to it.

export function SkontoHint({
  hint,
  current,
  onApply,
}: {
  readonly hint: readonly SkontoLevel[] | undefined;
  /** The Skonto fields as they are now. */
  readonly current: readonly SkontoForm[];
  readonly onApply: (levels: SkontoForm[]) => void;
}) {
  const t = useTranslations('review.skontoHint');
  if (!hint || hint.length === 0) return null;
  const suggested = skontoForm(hint);
  const taken = JSON.stringify(suggested) === JSON.stringify(current);
  return (
    <div className={styles['skontoHint']} data-testid="skonto-hint">
      <div>
        <p>
          <strong>{t('title')}</strong>
        </p>
        <ul>
          {hint.map((level) => (
            <li key={level.days}>
              {t('level', { percent: level.percent.replace('.', ','), days: level.days })}
            </li>
          ))}
        </ul>
      </div>
      {taken ? (
        <p role="status">{t('taken')}</p>
      ) : (
        <Button
          size="sm"
          variant="secondary"
          icon={<Icon name="check" size="sm" />}
          onClick={() => {
            onApply(suggested);
          }}
        >
          {t('apply')}
        </Button>
      )}
    </div>
  );
}
