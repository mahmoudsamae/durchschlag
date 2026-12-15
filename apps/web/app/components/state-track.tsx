'use client';

import type { InvoiceState } from '@durchschlag/core';
import { DURATION_MS, EASE, Icon } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import { useLayoutEffect, useRef } from 'react';

import { type Branch, branches, mainLine, positionOf } from '../../lib/track';
import styles from './state-track.module.css';

// The state track (design.md, signature interaction 4), drawn as progress bars. Stations, order and branches
// come from the core state machine (lib/track.ts). Passed segments are filled, the current one fills up in the
// accent, the paths that leave the main line branch off below their station. The sheet icon sits at the current
// station and slides there from its last place; with reduced motion it simply appears in the new place.

const MAIN = mainLine();
const BRANCHES = branches();
const branchesFrom = (s: InvoiceState): Branch[] => BRANCHES.filter((b) => b.from === s);
/** Paths that end the happy path, drawn in red-pen ink; cancellation is a regular, documented path. */
const FAILURE: ReadonlySet<InvoiceState> = new Set(['failed', 'validation_failed']);

export interface StateTrackProps {
  readonly state: InvoiceState;
  /** The state before the last transition: tells the two origins of `failed` apart (ADR-0007). */
  readonly previous?: InvoiceState | undefined;
  /** Accessible name, e.g. "Status der Rechnung". */
  readonly label: string;
}

/** `last` lives in the track: the sheet is remounted in each new station and must remember where it was. */
function Sheet({ last }: { readonly last: { current: DOMRect | null } }) {
  const ref = useRef<HTMLSpanElement>(null);
  // Runs after every render: if the sheet now stands somewhere else, slide it from where it was (FLIP).
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const now = el.getBoundingClientRect();
    const before = last.current;
    last.current = now;
    if (!before || (before.x === now.x && before.y === now.y)) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    el.animate(
      [
        { transform: `translate(${String(before.x - now.x)}px, ${String(before.y - now.y)}px)` },
        { transform: 'none' },
      ],
      { duration: DURATION_MS.slow * 1.5, easing: `cubic-bezier(${EASE.out.join(',')})` },
    );
  });
  return (
    <span ref={ref} className={styles['sheet']} aria-hidden="true" data-testid="track-sheet">
      <Icon name="document" size="sm" />
    </span>
  );
}

export function StateTrack({ state, previous, label }: StateTrackProps) {
  const t = useTranslations('track');
  const status = useTranslations('status');
  const at = positionOf(state, previous);
  const last = useRef<DOMRect | null>(null);
  const sheet = <Sheet last={last} />;

  return (
    <div className={styles['track']} data-testid="state-track" data-state={state}>
      <ol aria-label={label} className={styles['line']}>
        {MAIN.map((s) => {
          const done = at.done.includes(s);
          const current = at.branch === undefined && at.station === s;
          const off = branchesFrom(s);
          return (
            <li
              key={s}
              className={styles['station']}
              data-done={done ? '' : undefined}
              data-current={current ? '' : undefined}
              aria-current={current ? 'step' : undefined}
              data-station={s}
            >
              <span className={styles['dot']} aria-hidden="true">
                {done ? <Icon name="check" size="sm" /> : null}
              </span>
              <span className={styles['name']}>
                {status(s)}
                {done ? <span className={styles['visuallyHidden']}> ({t('done')})</span> : null}
                {current ? (
                  <span className={styles['visuallyHidden']}> ({t('current')})</span>
                ) : null}
              </span>
              {current ? sheet : null}
              {off.length > 0 ? (
                <ul className={styles['branches']} aria-label={t('branches', { state: status(s) })}>
                  {off.map((b) => {
                    const here = at.branch?.state === b.state && at.branch.from === b.from;
                    return (
                      <li
                        key={b.state}
                        className={styles['branch']}
                        data-failure={FAILURE.has(b.state) ? '' : undefined}
                        data-current={here ? '' : undefined}
                        aria-current={here ? 'step' : undefined}
                        data-branch={b.state}
                      >
                        {here ? sheet : null}
                        {status(b.state)}
                        {here ? (
                          <span className={styles['visuallyHidden']}> ({t('current')})</span>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
