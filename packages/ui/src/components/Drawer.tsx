'use client';

import * as RadixDialog from '@radix-ui/react-dialog';
import { AnimatePresence, useReducedMotion } from 'motion/react';
import * as m from 'motion/react-m';
import type { ReactNode } from 'react';

import { DURATION_MS, EASE, seconds } from '../motion.js';
import { Button } from './Button.js';
import styles from './Drawer.module.css';
import { Icon } from './Icon.js';
import { useReturnFocus } from './return-focus.js';

// A panel that slides in from the start edge (the mobile menu). Radix supplies focus trap, Escape, scroll
// lock and aria wiring, as for Dialog. With reduced motion it appears and disappears without animation.

export interface DrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: ReactNode;
  /** Accessible name of the close button, e.g. "Schließen". */
  readonly closeLabel: string;
  readonly children: ReactNode;
}

export function Drawer({ open, onOpenChange, title, closeLabel, children }: DrawerProps) {
  const reduce = useReducedMotion() ?? false;
  const returnFocus = useReturnFocus();
  const transition = { duration: reduce ? 0 : seconds(DURATION_MS.base), ease: EASE.out };

  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open ? (
          <RadixDialog.Portal forceMount>
            <RadixDialog.Overlay forceMount asChild>
              <m.div
                className={styles['overlay']}
                initial={{ opacity: 0 }}
                animate={{ opacity: 0.55 }}
                exit={{ opacity: 0 }}
                transition={transition}
              />
            </RadixDialog.Overlay>
            <RadixDialog.Content forceMount asChild aria-describedby={undefined} {...returnFocus}>
              <m.div
                className={styles['panel']}
                initial={{ x: '-100%' }}
                animate={{ x: 0 }}
                exit={{ x: '-100%' }}
                transition={transition}
              >
                <header className={styles['header']}>
                  <RadixDialog.Title className={styles['title']}>{title}</RadixDialog.Title>
                  <RadixDialog.Close asChild>
                    <Button variant="quiet" size="sm" aria-label={closeLabel}>
                      <Icon name="close" size="sm" />
                    </Button>
                  </RadixDialog.Close>
                </header>
                <div className={styles['body']}>{children}</div>
              </m.div>
            </RadixDialog.Content>
          </RadixDialog.Portal>
        ) : null}
      </AnimatePresence>
    </RadixDialog.Root>
  );
}
