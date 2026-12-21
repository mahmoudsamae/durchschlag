import type { ButtonHTMLAttributes, MouseEvent, ReactNode, Ref } from 'react';

import styles from './Button.module.css';
import { cx } from './cx.js';
import { Spinner } from './Spinner.js';

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly size?: 'md' | 'sm';
  /** Decorative icon before the label (use `<Icon />`). */
  readonly icon?: ReactNode;
  /**
   * Work in progress: a spinner replaces the icon and clicks are ignored. The button stays focusable
   * (aria-disabled, not disabled), so keyboard focus is not lost while the work runs.
   */
  readonly loading?: boolean;
  readonly ref?: Ref<HTMLButtonElement>;
}

/** The look of a Button for a link (navigation is a link, not a button): `<Link className={buttonClassName()}>`. */
export function buttonClassName({
  variant = 'primary',
  size = 'md',
}: { variant?: ButtonVariant; size?: 'md' | 'sm' } = {}): string {
  return cx(styles['button'], styles[variant], styles[size]);
}

// Only attached while loading, so a Button without handlers still renders in server components.
const ignore = (event: MouseEvent<HTMLButtonElement>) => {
  event.preventDefault();
};

export function Button({
  variant = 'primary',
  size = 'md',
  icon,
  loading = false,
  className,
  type = 'button',
  onClick,
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(styles['button'], styles[variant], styles[size], className)}
      {...(loading ? { 'aria-busy': true, 'aria-disabled': true, onClick: ignore } : {})}
      {...(!loading && onClick ? { onClick } : {})}
      {...rest}
    >
      {loading ? <Spinner /> : icon}
      {children}
    </button>
  );
}
