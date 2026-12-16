'use client';

import type { InputHTMLAttributes, Ref } from 'react';

import styles from './Control.module.css';
import { cx } from './cx.js';
import { useFieldControl } from './Field.js';
import numeric from './TextInput.module.css';

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  readonly type?: 'text' | 'email' | 'search' | 'tel' | 'url' | 'password' | 'date';
  /** Unit shown inside the field after the number, e.g. "€". Decorative; the label names the field. */
  readonly suffix?: string;
  readonly ref?: Ref<HTMLInputElement>;
}

/**
 * A single-line text input. With `inputMode="decimal"` or `"numeric"` it is a number field in the design
 * (ADR-0011): right-aligned, Geist Mono, tabular figures. That rule lives here, so no page repeats it.
 */
export function TextInput({
  type = 'text',
  suffix,
  className,
  inputMode,
  ...rest
}: TextInputProps) {
  const field = useFieldControl();
  const isNumeric = inputMode === 'decimal' || inputMode === 'numeric';
  const input = (
    <input
      type={type}
      className={cx(
        styles['control'],
        isNumeric && numeric['numeric'],
        suffix && numeric['withSuffix'],
        className,
      )}
      {...(inputMode ? { inputMode } : {})}
      {...field}
      {...rest}
    />
  );
  if (!suffix) return input;
  return (
    <span className={numeric['wrap']}>
      {input}
      <span className={numeric['suffix']} aria-hidden="true">
        {suffix}
      </span>
    </span>
  );
}
