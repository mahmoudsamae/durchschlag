'use client';

import { Button, Dialog, DialogContent, Icon } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';

import { useTour } from '../tour/tour';
import styles from './shell.module.css';

// "Hilfe": the way back to the guided tour, and the keyboard shortcuts in one place.

export function HelpDialog({
  open,
  onOpenChange,
  commandKey,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** "Strg K" or "⌘ K". */
  readonly commandKey: string;
}) {
  const t = useTranslations('help');
  const tCommon = useTranslations('common');
  const { start } = useTour();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('title')}
        closeLabel={tCommon('close')}
        actions={
          start ? (
            <Button
              icon={<Icon name="arrowRight" size="sm" />}
              onClick={() => {
                onOpenChange(false);
                start();
              }}
            >
              {t('startTour')}
            </Button>
          ) : null
        }
      >
        {start ? <p>{t('tour')}</p> : null}
        <dl className={styles['shortcuts']}>
          <div>
            <dt>{t('commands')}</dt>
            <dd>
              <kbd>{commandKey}</kbd>
            </dd>
          </div>
          <div>
            <dt>{t('check')}</dt>
            <dd>
              <kbd>{t('checkKey')}</kbd>
            </dd>
          </div>
          <div>
            <dt>{t('closeAny')}</dt>
            <dd>
              <kbd>Esc</kbd>
            </dd>
          </div>
        </dl>
      </DialogContent>
    </Dialog>
  );
}
