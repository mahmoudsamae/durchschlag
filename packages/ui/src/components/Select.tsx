'use client';

import type { Ref, SelectHTMLAttributes } from 'react';

import controlStyles from './Control.module.css';
import { cx } from './cx.js';
import { useFieldControl } from './Field.js';
import { Icon } from './Icon.js';
import styles from './Select.module.css';

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  readonly ref?: Ref<HTMLSelectElement>;
}

/** A native <select>: fully accessible on every platform, styled with our tokens (ADR-0010). */
export function Select({ className, children, ...rest }: SelectProps) {
  const field = useFieldControl();
  return (
    <span className={styles['wrap']}>
      <select
        className={cx(controlStyles['control'], styles['select'], className)}
        {...field}
        {...rest}
      >
        {children}
      </select>
      <Icon name="caretDown" size="sm" className={styles['caret']} />
    </span>
  );
}
