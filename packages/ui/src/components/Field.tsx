'use client';

import { createContext, useContext, useId, type ReactNode } from 'react';

import styles from './Field.module.css';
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
  readonly children: ReactNode;
}

export function Field({
  label,
  help,
  error,
  required = false,
  requiredLabel,
  id,
  children,
}: FieldProps) {
  const generated = useId();
  const controlId = id ?? generated;
  const helpId = help ? `${controlId}-help` : undefined;
  const errorId = error ? `${controlId}-error` : undefined;
  const describedBy = [errorId, helpId].filter(Boolean).join(' ') || undefined;

  return (
    <FieldContext value={{ id: controlId, describedBy, invalid: Boolean(error), required }}>
      <div className={styles['field']} data-invalid={error ? '' : undefined}>
        <label className={styles['label']} htmlFor={controlId}>
          {label}
          {required && requiredLabel ? (
            <span className={styles['required']}>{requiredLabel}</span>
          ) : null}
        </label>
        {children}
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
