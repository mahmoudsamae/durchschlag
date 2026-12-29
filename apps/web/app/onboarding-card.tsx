import type { OnboardingState } from '@durchschlag/db';
import { Button, Card, Icon } from '@durchschlag/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import styles from './dashboard.module.css';

// "Erste Schritte" on the dashboard of a real company. Every tick is read from the company's data by the server; the
// card itself knows nothing and stores nothing. It is gone when the four required steps are done, or when dismissed.

export type OnboardingItem = 'masterData' | 'numbers' | 'customer' | 'finalized' | 'team';

export interface OnboardingCardProps {
  readonly state: OnboardingState;
  /** Where each step is done; null when the role cannot do it (or the page does not exist for it). */
  readonly links: Readonly<Record<OnboardingItem, string | null>>;
  readonly dismiss: () => Promise<void>;
}

const REQUIRED = ['masterData', 'numbers', 'customer', 'finalized'] as const;
const ITEMS: readonly OnboardingItem[] = [...REQUIRED, 'team'];

export const onboardingOpen = (state: OnboardingState): boolean =>
  !state.dismissed && !REQUIRED.every((item) => state[item]);

export function OnboardingCard({ state, links, dismiss }: OnboardingCardProps) {
  const t = useTranslations('onboardingCard');
  return (
    <Card
      title={t('title')}
      data-testid="onboarding-card"
      meta={t('progress', {
        done: REQUIRED.filter((item) => state[item]).length,
        total: REQUIRED.length,
      })}
      footer={
        <form action={dismiss}>
          <Button type="submit" variant="quiet" size="sm">
            {t('dismiss')}
          </Button>
        </form>
      }
    >
      <ol className={styles['steps']}>
        {ITEMS.map((item) => {
          const href = links[item];
          return (
            <li key={item} data-done={state[item]}>
              <span className={styles['stepMark']}>
                {state[item] ? <Icon name="check" size="sm" /> : null}
              </span>
              <div>
                <p className={styles['stepTitle']}>
                  {href === null ? (
                    t(`items.${item}.title`)
                  ) : (
                    <Link href={href}>{t(`items.${item}.title`)}</Link>
                  )}{' '}
                  {item === 'team' ? (
                    <span className={styles['muted']}>{t('optional')}</span>
                  ) : null}
                  <span className="visually-hidden">{state[item] ? t('done') : t('open')}</span>
                </p>
                <p className={styles['muted']}>
                  {href === null && !state[item] ? t('ownerOnly') : t(`items.${item}.text`)}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}
