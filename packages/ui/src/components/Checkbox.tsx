'use client';

import { useId, type InputHTMLAttributes, type ReactNode, type Ref } from 'react';

import styles from './Checkbox.module.css';
import { cx } from './cx.js';

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  readonly label: ReactNode;
  readonly help?: ReactNode;
  readonly ref?: Ref<HTMLInputElement>;
}

export function Checkbox({ label, help, id, className, ...rest }: CheckboxProps) {
  const generated = useId();
  const inputId = id ?? generated;
  const helpId = help ? `${inputId}-help` : undefined;
  return (
    <div className={cx(styles['row'], className)}>
      <input
        id={inputId}
        type="checkbox"
        className={styles['box']}
        aria-describedby={helpId}
        {...rest}
      />
      <span className={styles['text']}>
        <label htmlFor={inputId} className={styles['label']}>
          {label}
        </label>
        {help ? (
          <span id={helpId} className={styles['help']}>
            {help}
          </span>
        ) : null}
      </span>
    </div>
  );
}
