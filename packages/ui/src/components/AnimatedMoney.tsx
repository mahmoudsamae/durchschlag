'use client';

import { cents as toCents, type Cents } from '@durchschlag/core';
import { useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';

import { DURATION_MS } from '../motion.js';
import styles from './AnimatedMoney.module.css';

// A total that runs to its new value. Money stays integer cents (AGENTS.md rule 6): each frame shows
// from + trunc((to - from) * p / 1000) with an integer progress p in per mille, and the last frame is
// exactly `to`. Only the display moves; the value itself comes from core and is never computed here.
// Screen readers get the final value once, not every frame. The first render and reduced motion do not
// animate.

/** Integer cents between `from` and `to` at `permille` (0..1000) of the way. Pure, exact at both ends. */
export function interpolateCents(from: Cents, to: Cents, permille: number): Cents {
  const p = Math.min(1000, Math.max(0, Math.round(permille)));
  return toCents(from + Math.trunc(((to - from) * p) / 1000));
}

/** Ease-out cubic, mapped to an integer per-mille progress. */
function progressAt(elapsed: number, duration: number): number {
  const t = Math.min(1, elapsed / duration);
  return Math.round((1 - (1 - t) ** 3) * 1000);
}

export interface AnimatedMoneyProps {
  readonly cents: Cents;
  /** Formats integer cents for display, e.g. (c) => `${formatAmountDe(c)} €`. */
  readonly format: (cents: Cents) => string;
  readonly className?: string | undefined;
}

export function AnimatedMoney({ cents, format, className }: AnimatedMoneyProps) {
  const reduce = useReducedMotion() ?? false;
  const [shown, setShown] = useState(cents);
  const from = useRef(cents);

  useEffect(() => {
    const start = from.current;
    from.current = cents;
    if (reduce || start === cents) {
      setShown(cents);
      return;
    }
    let frame = 0;
    const began = performance.now();
    const tick = (now: number) => {
      const p = progressAt(now - began, DURATION_MS.count);
      setShown(p >= 1000 ? cents : interpolateCents(start, cents, p));
      if (p < 1000) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [cents, reduce]);

  return (
    <span className={className}>
      <span className={styles['figures']} aria-hidden="true">
        {format(shown)}
      </span>
      <span className="visually-hidden">{format(cents)}</span>
    </span>
  );
}
