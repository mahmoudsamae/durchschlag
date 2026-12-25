'use client';

import { Button, Card, Field, Select, TextInput } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import { useActionState, useState } from 'react';

import type { CustomerErrors, CustomerField, CustomerValues } from '../../lib/customers/form';
import styles from '../account.module.css';
import { saveCustomerAction, type CustomerState } from './actions';

// The customer form (ADR-0020). Typed values survive a failed save: the form is shown again from the values the
// server sends back. A Leitweg-ID fixes the format to XRechnung; the server enforces the same.

export function CustomerForm({
  id,
  initial,
  editable,
}: {
  /** Empty for a new customer. */
  readonly id: string;
  readonly initial: CustomerValues;
  readonly editable: boolean;
}) {
  const t = useTranslations('customers');
  const required = useTranslations('common')('required');
  const [state, action, pending] = useActionState<CustomerState, FormData>(saveCustomerAction, {
    status: 'idle',
  });
  const values = state.status === 'idle' ? initial : state.values;
  const errors: CustomerErrors = state.status === 'error' ? state.errors : {};
  const [kind, setKind] = useState(initial.referenceKind);
  const [reference, setReference] = useState(initial.buyerReference);
  const leitweg = kind === 'leitweg' && reference.trim() !== '';

  const error = (field: CustomerField) => {
    const code = errors[field];
    return code ? { error: t(`errors.${code}`) } : {};
  };

  const text = (
    field: CustomerField,
    options: {
      required?: boolean;
      help?: string;
      type?: 'email';
      inputMode?: 'numeric' | 'decimal';
      suffix?: string;
      autoComplete?: string;
      onChange?: (value: string) => void;
    } = {},
  ) => (
    <Field
      label={t(`fields.${field}`)}
      {...(options.help ? { help: options.help } : {})}
      {...error(field)}
      {...(options.required ? { required: true, requiredLabel: required } : {})}
    >
      <TextInput
        name={field}
        defaultValue={values[field]}
        autoComplete={options.autoComplete ?? 'off'}
        {...(options.type ? { type: options.type } : {})}
        {...(options.inputMode ? { inputMode: options.inputMode } : {})}
        {...(options.suffix ? { suffix: options.suffix } : {})}
        {...(options.onChange
          ? {
              onChange: (e: { target: { value: string } }) => {
                options.onChange?.(e.target.value);
              },
            }
          : {})}
      />
    </Field>
  );

  return (
    <form action={action} className={styles['form']} noValidate>
      <input type="hidden" name="id" value={id} />
      {state.status === 'saved' ? (
        <p className={styles['notice']} role="status">
          {t('saved')}
        </p>
      ) : null}
      {state.status === 'error' ? (
        <p className={styles['notice']} data-tone="warn" role="alert">
          {t('notSaved')}
        </p>
      ) : null}
      <fieldset className={styles['fieldset']} disabled={!editable || pending}>
        <Card title={t('sections.address')}>
          <div className={styles['grid']}>
            <div className={styles['wide']}>{text('name', { required: true })}</div>
            <div className={styles['wide']}>{text('street', { required: true })}</div>
            {text('postalCode', { required: true })}
            {text('city', { required: true })}
            {text('country', { required: true, help: t('help.country') })}
            {text('vatId', { help: t('help.vatId') })}
          </div>
        </Card>
        <Card title={t('sections.delivery')}>
          <div className={styles['grid']}>
            <div className={styles['wide']}>
              {text('email', { type: 'email', required: leitweg, help: t('help.email') })}
            </div>
            <Field label={t('fields.referenceKind')} {...error('referenceKind')}>
              <Select
                key={values.referenceKind}
                name="referenceKind"
                defaultValue={values.referenceKind}
                onChange={(e) => {
                  setKind(e.target.value);
                }}
              >
                <option value="own">{t('reference.own')}</option>
                <option value="leitweg">{t('reference.leitweg')}</option>
              </Select>
            </Field>
            {text('buyerReference', {
              help: kind === 'leitweg' ? t('help.leitweg') : t('help.ownReference'),
              onChange: setReference,
            })}
            <Field
              label={t('fields.defaultFormat')}
              {...(leitweg ? { help: t('help.formatForced') } : {})}
              {...error('defaultFormat')}
            >
              <Select
                key={leitweg ? 'forced' : values.defaultFormat}
                name="defaultFormat"
                defaultValue={leitweg ? 'xrechnung' : values.defaultFormat}
                disabled={leitweg}
              >
                <option value="zugferd">{t('zugferd')}</option>
                <option value="xrechnung">{t('xrechnung')}</option>
              </Select>
            </Field>
          </div>
        </Card>
        <Card title={t('sections.payment')}>
          <div className={styles['grid']}>
            {text('paymentDays', { inputMode: 'numeric', help: t('help.paymentDays') })}
            <div className={styles['wide']}>
              {text('paymentTerms', { help: t('help.paymentTerms') })}
            </div>
            {text('skontoDays1', { inputMode: 'numeric' })}
            {text('skontoPercent1', { inputMode: 'decimal', suffix: '%' })}
            {text('skontoDays2', { inputMode: 'numeric' })}
            {text('skontoPercent2', { inputMode: 'decimal', suffix: '%' })}
          </div>
          <p className={styles['muted']}>{t('help.skonto')}</p>
        </Card>
      </fieldset>
      {editable ? (
        <div className={styles['actions']}>
          <Button type="submit" loading={pending}>
            {t('save')}
          </Button>
        </div>
      ) : (
        <p className={styles['muted']}>{t('readOnly')}</p>
      )}
    </form>
  );
}
