'use client';

import { Button, Card, Field, MarginNote, TextInput, type FieldProps } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import { useActionState, type ReactNode } from 'react';

import type { LegalNoteId } from '../../../content/legal-notes';
import type {
  CompanyErrors,
  CompanyField,
  CompanyValues,
} from '../../../lib/settings/company-form';
import { useWhy } from '../../components/review/why-note';
import styles from '../../account.module.css';
import { saveCompanyAction, type CompanyState } from './actions';

// The master-data form (ADR-0016). Typed values survive a failed save: the form is shown again from the values the
// server sends back. "Warum?" notes come from content/legal-notes.ts (verified sources only).

interface WhyFieldProps extends Omit<FieldProps, 'action' | 'children' | 'label'> {
  readonly label: string;
  readonly why: LegalNoteId | undefined;
  readonly children: ReactNode;
}

function WhyField({ why, label, children, ...rest }: WhyFieldProps) {
  // Hooks need a stable call order: a field without a note still calls useWhy and discards the result.
  const w = useWhy(why ?? 'issue-date', label);
  return (
    <Field label={label} {...rest} action={why ? w.button : undefined}>
      {children}
      {why ? w.note : null}
    </Field>
  );
}

export function CompanyForm({
  initial,
  editable,
}: {
  readonly initial: CompanyValues;
  readonly editable: boolean;
}) {
  const t = useTranslations('settings.company');
  const required = useTranslations('common')('required');
  const [state, action, pending] = useActionState<CompanyState, FormData>(saveCompanyAction, {
    status: 'idle',
  });
  const values: CompanyValues = state.status === 'idle' ? initial : state.values;
  const errors: CompanyErrors = state.status === 'error' ? state.errors : {};

  const text = (
    field: CompanyField,
    options: {
      why?: LegalNoteId;
      type?: 'email' | 'tel';
      autoComplete?: string;
      help?: boolean;
      required?: boolean;
    } = {},
  ) => {
    const code = errors[field];
    return (
      <WhyField
        key={field}
        label={t(`fields.${field}`)}
        why={options.why}
        {...(options.help ? { help: t(`help.${field as 'vatId'}`) } : {})}
        {...(code ? { error: t(`errors.${code}`) } : {})}
        {...(options.required === false ? {} : { required: true, requiredLabel: required })}
      >
        <TextInput
          name={field}
          defaultValue={values[field]}
          {...(options.type ? { type: options.type } : {})}
          {...(options.autoComplete ? { autoComplete: options.autoComplete } : {})}
          maxLength={200}
        />
      </WhyField>
    );
  };

  return (
    <form action={action} className={styles['form']} noValidate>
      {state.status === 'saved' ? (
        <p className={styles['notice']} role="status">
          {t('saved')}
        </p>
      ) : null}
      {state.status === 'step-up' ? <MarginNote>{t('stepUp')}</MarginNote> : null}
      {state.status === 'demo' ? <MarginNote>{t('demo')}</MarginNote> : null}
      <fieldset className={styles['fieldset']} disabled={!editable || pending}>
        <Card title={t('sections.company')}>
          <div className={styles['grid']}>
            {text('name', { why: 'seller-address', autoComplete: 'organization' })}
          </div>
        </Card>
        <Card title={t('sections.address')}>
          <div className={styles['grid']}>
            <div className={styles['wide']}>
              {text('street', { autoComplete: 'street-address' })}
            </div>
            {text('postalCode', { autoComplete: 'postal-code' })}
            {text('city', { autoComplete: 'address-level2' })}
            {text('country', { autoComplete: 'country' })}
          </div>
        </Card>
        <Card title={t('sections.tax')}>
          <div className={styles['grid']}>
            {text('vatId', { why: 'seller-tax-id', help: true, required: false })}
            {text('taxRegistrationId', { help: true, required: false })}
            <div className={styles['wide']}>
              {text('legalRegistrationId', { why: 'seller-register', help: true, required: false })}
            </div>
          </div>
        </Card>
        <Card title={t('sections.contact')}>
          <div className={styles['grid']}>
            {text('contactName', { why: 'seller-contact', autoComplete: 'name' })}
            {text('contactPhone', { type: 'tel', autoComplete: 'tel' })}
            {text('contactEmail', { type: 'email', autoComplete: 'email', help: true })}
          </div>
        </Card>
        <Card title={t('sections.payment')}>
          <div className={styles['grid']}>
            <div className={styles['wide']}>
              {text('iban', { why: 'seller-payment', help: true, autoComplete: 'off' })}
            </div>
            {text('bic', { required: false, autoComplete: 'off' })}
            <div className={styles['wide']}>
              {text('paymentTerms', { help: true, required: false })}
            </div>
          </div>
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
