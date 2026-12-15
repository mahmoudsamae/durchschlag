'use client';

import type { InputHTMLAttributes, Ref } from 'react';

import styles from './Control.module.css';
import { cx } from './cx.js';
import { useFieldControl } from './Field.js';

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  readonly type?: 'text' | 'email' | 'search' | 'tel' | 'url' | 'password' | 'date';
  readonly ref?: Ref<HTMLInputElement>;
}

export function TextInput({ type = 'text', className, ...rest }: TextInputProps) {
  const field = useFieldControl();
  return <input type={type} className={cx(styles['control'], className)} {...field} {...rest} />;
}
