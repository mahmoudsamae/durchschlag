'use client';

import { createContext, useContext, useId, type ReactNode } from 'react';

import styles from './Field.module.css';
import { Icon } from './Icon.js';
import { useInView } from './in-view.js';
import { MarginNote } from './MarginNote.js';

interface FieldContextValue {
  readonly id: string;
  readonly describedBy: string | undefined;
  readonly invalid: boolean;
  readonly required: boolean;
}

const FieldContext = createContext<FieldContextValue | null>(null);

/** Props a control inside a `<Field>` spreads onto its input. Empty outside a Field. */
export function useFieldControl(): {
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
  required?: true;
} {
  const ctx = useContext(FieldContext);
  if (!ctx) return {};
  return {
    id: ctx.id,
    ...(ctx.describedBy ? { 'aria-describedby': ctx.describedBy } : {}),
    ...(ctx.invalid ? { 'aria-invalid': true as const } : {}),
    ...(ctx.required ? { required: true as const } : {}),
  };
}

export interface FieldProps {
  readonly label: ReactNode;
  /** Short help below the control. */
  readonly help?: ReactNode;
  /** Error in plain words: what happened and how to fix it. Shown as a red-pen margin note. */
  readonly error?: ReactNode;
  readonly required?: boolean;
  /** Visible marker for required fields, e.g. "Pflichtfeld" (from the message file). */
  readonly requiredLabel?: string;
  readonly id?: string;
  /**
   * Marks a value that needs a human look, e.g. "KI-gestützt erkannt · bitte prüfen" for a low-confidence
   * extraction. Shown with a moving accent border and a ✦ note, and announced with the control.
   */
  readonly flag?: ReactNode;
  /**
   * What kind of look the flag asks for. `ai` (the default) is the model's mark: the sparkle and the moving accent
   * border. `look` is the quiet mark of a rule or template value with low confidence: a plain note, no sparkle, no
   * animation. The two must not be mistaken for each other: only a model's value is "KI-gestützt" (EU AI Act Art. 50).
   */
  readonly flagKind?: 'ai' | 'look';
  /**
   * Where a pre-filled value came from, e.g. "Per Regel erkannt". A quiet tag below the control; when the field is
   * also flagged, the flag says it instead.
   */
  readonly source?: ReactNode;
  /** Small control beside the label, e.g. a "Warum?" link. Rendered outside the `<label>`. */
  readonly action?: ReactNode;
  readonly children: ReactNode;
}

export function Field({
  label,
  help,
  error,
  required = false,
  requiredLabel,
  id,
  flag,
  flagKind = 'ai',
  source,
  action,
  children,
}: FieldProps) {
  const generated = useId();
  const controlId = id ?? generated;
  const helpId = help ? `${controlId}-help` : undefined;
  const errorId = error ? `${controlId}-error` : undefined;
  const flagId = flag ? `${controlId}-flag` : undefined;
  const sourceId = !flag && source ? `${controlId}-source` : undefined;
  const describedBy = [errorId, flagId, sourceId, helpId].filter(Boolean).join(' ') || undefined;
  const inView = useInView();

  const labelElement = (
    <label className={styles['label']} htmlFor={controlId}>
      {label}
      {required && requiredLabel ? (
        <span className={styles['required']}>{requiredLabel}</span>
      ) : null}
    </label>
  );

  return (
    <FieldContext value={{ id: controlId, describedBy, invalid: Boolean(error), required }}>
      <div
        className={styles['field']}
        data-invalid={error ? '' : undefined}
        data-flagged={flag ? '' : undefined}
        data-flag-kind={flag ? flagKind : undefined}
      >
        {action ? (
          <div className={styles['labelRow']}>
            {labelElement}
            {action}
          </div>
        ) : (
          labelElement
        )}
        {flag && flagKind === 'ai' ? (
          // The frame carries the moving accent border of a flagged value (Field.module.css).
          <div className={styles['aiFrame']} {...inView}>
            {children}
          </div>
        ) : (
          children
        )}
        {flag ? (
          <p id={flagId} className={flagKind === 'ai' ? styles['flag'] : styles['flagLook']}>
            {flagKind === 'ai' ? <Icon name="sparkle" size="sm" /> : null}
            {flag}
          </p>
        ) : null}
        {sourceId ? (
          <p id={sourceId} className={styles['source']}>
            {source}
          </p>
        ) : null}
        {help ? (
          <p id={helpId} className={styles['help']}>
            {help}
          </p>
        ) : null}
        {error ? <MarginNote id={errorId}>{error}</MarginNote> : null}
      </div>
    </FieldContext>
  );
}
