'use client';

import { useState, type InputHTMLAttributes, type Ref } from 'react';

import { type DateLocale, formatDateText, parseDateText } from '../date-text.js';
import controlStyles from './Control.module.css';
import { cx } from './cx.js';
import { useFieldControl } from './Field.js';

export interface DateInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'value' | 'defaultValue' | 'onChange'
> {
  /** ISO date ("2026-12-14"), or "" when empty. Any other text is shown as it is (an earlier invalid entry). */
  readonly value: string;
  /**
   * Called on every change: the ISO date when the text is a valid date, otherwise null, together with the text as
   * typed. The owner shows the error message (through Field); no UI text lives here.
   */
  readonly onValueChange: (iso: string | null, text: string) => void;
  /** "de": 14.12.2026, "en": 14/12/2026 (day first). */
  readonly locale?: DateLocale;
  readonly ref?: Ref<HTMLInputElement>;
}

/**
 * Date input in the German (or English, day-first) form instead of the browser's date picker, whose format follows
 * the browser, not the page. Parses to ISO with integer arithmetic only: no time zone can move a day.
 */
export function DateInput({
  value,
  onValueChange,
  locale = 'de',
  className,
  onBlur,
  ...rest
}: DateInputProps) {
  const field = useFieldControl();
  const [text, setText] = useState(() => formatDateText(value, locale));
  const [last, setLast] = useState({ value, locale });

  // Follow outside changes (a reset, a language switch) without fighting the user's typing.
  if (value !== last.value || locale !== last.locale) {
    setLast({ value, locale });
    const typed = parseDateText(text, last.locale);
    if (locale !== last.locale || !(typed.ok && typed.iso === value)) {
      setText(formatDateText(value, locale));
    }
  }

  const parsed = parseDateText(text, locale);
  const invalid = !parsed.ok && parsed.problem !== 'empty';

  return (
    <input
      type="text"
      autoComplete="off"
      spellCheck={false}
      className={cx(controlStyles['control'], className)}
      {...field}
      {...(invalid ? { 'aria-invalid': true } : {})}
      {...rest}
      value={text}
      onChange={(e) => {
        const next = e.target.value;
        setText(next);
        const r = parseDateText(next, locale);
        const iso = r.ok ? r.iso : null;
        setLast({ value: iso ?? next, locale });
        onValueChange(iso, next);
      }}
      onBlur={(e) => {
        // Tidy a valid entry into the full form: "1.2.2026" -> "01.02.2026".
        if (parsed.ok) setText(formatDateText(parsed.iso, locale));
        onBlur?.(e);
      }}
    />
  );
}
