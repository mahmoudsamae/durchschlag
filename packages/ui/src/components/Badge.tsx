'use client';

import type { InvoiceState } from '@durchschlag/core';
import { useReducedMotion } from 'motion/react';
import * as m from 'motion/react-m';
import { useEffect, useRef } from 'react';

import { DURATION_MS, EASE, seconds } from '../motion.js';
import styles from './Badge.module.css';
import { cx } from './cx.js';
import { useInView } from './in-view.js';

export type BadgeTone = 'quiet' | 'progress' | 'attention' | 'ready' | 'done' | 'problem' | 'void';

/** How each invoice state looks. Every state of the core state machine has exactly one tone. */
export const STATE_TONE = {
  uploaded: 'quiet',
  extracting: 'progress',
  extracted: 'quiet',
  in_review: 'attention',
  reviewed: 'ready',
  validated: 'done',
  finalized: 'done',
  sent: 'done',
  failed: 'problem',
  validation_failed: 'problem',
  cancelled: 'void',
} as const satisfies Record<InvoiceState, BadgeTone>;

export interface BadgeProps {
  readonly state: InvoiceState;
  /** Visible text for the state (from the message file). */
  readonly label: string;
  readonly className?: string;
}

/**
 * Invoice status as a pill. The tone carries meaning twice: color and the mark shape, never color alone.
 * States that wait for someone ("attention", "progress") pulse or turn, only while on screen. When the state changes, the new label drops
 * in briefly; the first render and reduced motion do not animate.
 */
export function Badge({ state, label, className }: BadgeProps) {
  const tone = STATE_TONE[state];
  const reduce = useReducedMotion() ?? false;
  const mounted = useRef(false);
  const inView = useInView();
  useEffect(() => {
    mounted.current = true;
  }, []);

  return (
    <m.span
      key={state}
      className={cx(styles['badge'], styles[tone], className)}
      data-state={state}
      {...inView}
      initial={mounted.current && !reduce ? { opacity: 0, y: -4 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: seconds(DURATION_MS.slow), ease: EASE.out }}
    >
      <span className={styles['mark']} aria-hidden="true" />
      {label}
    </m.span>
  );
}
