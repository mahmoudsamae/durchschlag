'use client';

import { Button, Card, Field, MarginNote, TextInput } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import styles from '../account.module.css';
import { requestLinkAction, type LoginState } from './actions';

// Step 1 of the magic link. The answer after sending is the same for every address; only a malformed address and the
// client's own limit are announced.

export function LoginForm({ linkError, devHint }: { linkError: boolean; devHint: boolean }) {
  const t = useTranslations('login');
  const required = useTranslations('common')('required');
  const [state, action, pending] = useActionState<LoginState, FormData>(requestLinkAction, {
    status: 'idle',
  });

  if (state.status === 'sent') {
    return (
      <Card title={t('sentTitle')} className={styles['sent']}>
        <div className={styles['sent']} role="status">
          <p>{t('sentBody')}</p>
          {devHint ? <p className={styles['muted']}>{t('devHint')}</p> : null}
        </div>
      </Card>
    );
  }

  return (
    <Card>
      <form action={action} className={styles['form']} noValidate>
        {linkError && state.status === 'idle' ? (
          <MarginNote id="link-error">{t('errors.link')}</MarginNote>
        ) : null}
        <Field
          label={t('emailLabel')}
          help={t('emailHelp')}
          required
          requiredLabel={required}
          error={
            state.status === 'invalid'
              ? t('errors.invalid')
              : state.status === 'too-many'
                ? t('errors.tooMany')
                : undefined
          }
        >
          <TextInput name="email" type="email" autoComplete="email" inputMode="email" autoFocus />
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
