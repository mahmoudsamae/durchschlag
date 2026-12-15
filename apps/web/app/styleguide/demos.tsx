'use client';

import { cents, INVOICE_STATES, type Cents } from '@durchschlag/core';
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTrigger,
  Field,
  Icon,
  NumberInput,
  Select,
  Sheet,
  Stamp,
  TextInput,
  useToast,
} from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import styles from './styleguide.module.css';

export function FormDemo() {
  const t = useTranslations('styleguide.forms');
  const common = useTranslations('common');
  const [amount, setAmount] = useState<Cents | null>(cents(218240));

  return (
    <div className={styles['formGrid']}>
      <div className={styles['formColumn']}>
        <Field label={t('number')} help={t('numberHelp')}>
          <TextInput placeholder={t('numberPlaceholder')} />
        </Field>
        <Field label={t('buyer')} required requiredLabel={common('required')}>
          <TextInput defaultValue={t('buyerValue')} autoComplete="organization" />
        </Field>
        <Field label={t('amount')} help={t('amountHelp')}>
          <NumberInput value={amount} onValueChange={setAmount} suffix={common('currency')} />
        </Field>
        <Field label={t('vat')}>
          <Select defaultValue="19">
            <option value="19">{t('vat19')}</option>
            <option value="7">{t('vat7')}</option>
            <option value="0">{t('vat0')}</option>
          </Select>
        </Field>
        <Checkbox label={t('smallBusiness')} help={t('smallBusinessHelp')} />
      </div>
      <Sheet padding="md" className={styles['formColumn']}>
        <Field label={t('iban')} error={t('ibanError')}>
          <TextInput defaultValue={t('ibanValue')} className={styles['mono']} spellCheck={false} />
        </Field>
        <Field label={t('amount')}>
          <NumberInput value={amount} onValueChange={setAmount} suffix={common('currency')} />
        </Field>
      </Sheet>
    </div>
  );
}

export function OverlayDemo() {
  const t = useTranslations('styleguide.overlays');
  const common = useTranslations('common');
  const toast = useToast();

  return (
    <div className={styles['row']}>
      <Dialog>
        <DialogTrigger asChild>
          <Button variant="secondary">{t('openDialog')}</Button>
        </DialogTrigger>
        <DialogContent
          title={t('dialogTitle')}
          description={t('dialogDescription')}
          closeLabel={common('close')}
          actions={
            <>
              <DialogClose asChild>
                <Button variant="quiet">{t('dialogCancel')}</Button>
              </DialogClose>
              <DialogClose asChild>
                <Button variant="danger">{t('dialogConfirm')}</Button>
              </DialogClose>
            </>
          }
        />
      </Dialog>
      <Button
        variant="secondary"
        onClick={() => {
          toast.show({
            title: t('toastTitle'),
            description: t('toastDescription'),
            tone: 'success',
          });
        }}
      >
        {t('showToast')}
      </Button>
    </div>
  );
}

export function StampDemo() {
  const t = useTranslations('styleguide.stamp');
  const stamp = useTranslations('stamp');
  const [round, setRound] = useState(0);
  return (
    <div className={styles['stampDemo']}>
      <div className={styles['stamps']}>
        <Stamp
          key={round}
          landing={round > 0}
          label={stamp('approved')}
          detail={stamp('standard')}
          note={stamp('date')}
        />
        <Stamp label={stamp('rejected')} detail={stamp('ruleRef')} tone="rejected" />
      </div>
      <Button
        variant="secondary"
        size="sm"
        icon={<Icon name="replay" size="sm" />}
        onClick={() => {
          setRound((r) => r + 1);
        }}
      >
        {t('replay')}
      </Button>
    </div>
  );
}

export function StatusDemo() {
  const t = useTranslations('styleguide.status');
  const status = useTranslations('status');
  const [index, setIndex] = useState(INVOICE_STATES.indexOf('in_review'));
  const state = INVOICE_STATES[index % INVOICE_STATES.length] ?? 'uploaded';
  return (
    <div className={styles['row']}>
      <span className={styles['label']}>{t('live')}</span>
      <span aria-live="polite">
        <Badge state={state} label={status(state)} />
      </span>
      <Button
        variant="secondary"
        size="sm"
        icon={<Icon name="arrowRight" size="sm" />}
        onClick={() => {
          setIndex((i) => i + 1);
        }}
      >
        {t('advance')}
      </Button>
    </div>
  );
}
