'use client';

import type { Cents } from '@durchschlag/core';
import { useState, type InputHTMLAttributes, type Ref } from 'react';

import controlStyles from './Control.module.css';
import { cx } from './cx.js';
import { useFieldControl } from './Field.js';
import { formatAmountDe, parseAmountDe } from './money-text.js';
import styles from './NumberInput.module.css';

export interface NumberInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'value' | 'defaultValue' | 'onChange'
> {
  /** Amount in integer cents, or null when empty. */
  readonly value: Cents | null;
  /** Called with integer cents, or null when the text is empty or not a valid amount. */
  readonly onValueChange: (value: Cents | null) => void;
  /** Unit shown after the number, e.g. "€". */
  readonly suffix?: string;
  readonly ref?: Ref<HTMLInputElement>;
}

/** Money input: German format ("1.234,56"), right-aligned, tabular figures, integer cents in and out. */
export function NumberInput({
  value,
  onValueChange,
  suffix,
  className,
  onBlur,
  ...rest
}: NumberInputProps) {
  const field = useFieldControl();
  const [text, setText] = useState(() => (value === null ? '' : formatAmountDe(value)));
  const [lastValue, setLastValue] = useState(value);

  // Follow outside changes of `value` (e.g. a reset) without fighting the user's typing.
  if (value !== lastValue) {
    setLastValue(value);
    if (value !== parseAmountDe(text)) setText(value === null ? '' : formatAmountDe(value));
  }

  const parsed = parseAmountDe(text);
  const unparseable = text.trim() !== '' && parsed === null;

  return (
    <span className={styles['wrap']}>
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        className={cx(controlStyles['control'], styles['input'], className)}
        {...field}
        {...(unparseable ? { 'aria-invalid': true } : {})}
        {...rest}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const next = parseAmountDe(e.target.value);
          setLastValue(next);
          onValueChange(next);
        }}
        onBlur={(e) => {
          if (parsed !== null) setText(formatAmountDe(parsed));
          onBlur?.(e);
        }}
      />
      {suffix ? (
        <span className={styles['suffix']} aria-hidden="true">
          {suffix}
        </span>
      ) : null}
    </span>
  );
}
