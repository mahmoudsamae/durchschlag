'use client';

import { Button, Card, Field, TextInput } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import styles from '../account.module.css';
import { createCompanyAction, type OnboardingState } from './actions';

export function OnboardingForm() {
  const t = useTranslations('onboarding');
  const required = useTranslations('common')('required');
  const [state, action, pending] = useActionState<OnboardingState, FormData>(createCompanyAction, {
    status: 'idle',
  });
  return (
    <Card>
      <form action={action} className={styles['form']} noValidate>
        <Field
          label={t('nameLabel')}
          help={t('nameHelp')}
          required
          requiredLabel={required}
          error={
            state.status === 'invalid'
              ? t('errors.invalid')
              : state.status === 'too-many-companies'
                ? t('errors.tooManyCompanies')
                : undefined
          }
        >
          <TextInput name="name" autoComplete="organization" maxLength={200} autoFocus />
        </Field>
        <div className={styles['actions']}>
          <Button type="submit" loading={pending}>
            {t('submit')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
