'use client';

import { Button, Field, TextInput } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import styles from '../../account.module.css';
import { savePrefixAction, saveStartAction, type NumbersState } from './actions';

// One range of the number settings: the prefix from a year on, and the first number of a year. A change that the
// database refuses (numbers already issued) is explained in plain words; the form offers the next year instead.

const IDLE: NumbersState = { status: 'idle' };

function Outcome({ state }: { readonly state: NumbersState }) {
  const t = useTranslations('settings.numbers');
  if (state.status === 'idle') return null;
  return (
    <p
      className={styles['notice']}
      role="status"
      data-tone={state.status === 'saved' ? 'ok' : 'warn'}
    >
      {state.status === 'saved' ? t('saved') : t(`errors.${state.code}`)}
    </p>
  );
}

export function PrefixForm({
  kind,
  prefix,
  fromYear,
  editable,
}: {
  readonly kind: '380' | '381';
  readonly prefix: string;
  /** The first year that still has no numbers in this range: the change applies from there. */
  readonly fromYear: number;
  readonly editable: boolean;
}) {
  const t = useTranslations('settings.numbers');
  const [state, action, pending] = useActionState(savePrefixAction, IDLE);
  return (
    <form action={action} className={styles['rowForm']}>
      <input type="hidden" name="kind" value={kind} />
      <Field label={t('prefix')} help={t('prefixHelp')}>
        <TextInput name="prefix" defaultValue={prefix} maxLength={8} disabled={!editable} />
      </Field>
      <Field label={t('fromYear')}>
        <TextInput
          name="fromYear"
          defaultValue={String(fromYear)}
          inputMode="numeric"
          maxLength={4}
          disabled={!editable}
        />
      </Field>
      {editable ? (
        <Button type="submit" loading={pending}>
          {t('savePrefix')}
        </Button>
      ) : null}
      <Outcome state={state} />
    </form>
  );
}

export function StartForm({
  kind,
  year,
  first,
  locked,
  editable,
}: {
  readonly kind: '380' | '381';
  readonly year: number;
  readonly first: number;
  /** A number of this range and year was already issued: the start can no longer change. */
  readonly locked: boolean;
  readonly editable: boolean;
}) {
  const t = useTranslations('settings.numbers');
  const [state, action, pending] = useActionState(saveStartAction, IDLE);
  const disabled = !editable || locked;
  return (
    <form action={action} className={styles['rowForm']}>
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="year" value={String(year)} />
      <Field
        label={t('startFor', { year })}
        help={locked ? t('startLocked') : t('startHelp', { year })}
      >
        <TextInput
          name="first"
          defaultValue={String(first)}
          inputMode="numeric"
          maxLength={8}
          disabled={disabled}
        />
      </Field>
      {disabled ? null : (
        <Button type="submit" loading={pending}>
          {t('saveStart')}
        </Button>
      )}
      <Outcome state={state} />
    </form>
  );
}
