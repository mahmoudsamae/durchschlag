'use client';

import * as RadixDialog from '@radix-ui/react-dialog';
import { AnimatePresence, useReducedMotion } from 'motion/react';
import * as m from 'motion/react-m';
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';

import { DURATION_MS, EASE, seconds } from '../motion.js';
import { Button } from './Button.js';
import styles from './Dialog.module.css';
import { Icon } from './Icon.js';
import { useReturnFocus } from './return-focus.js';

// Radix supplies focus trap, Escape, scroll lock and aria wiring (ADR-0010); the look and motion are ours.
// The open state lives here so the content can play an exit animation before it unmounts.

const OpenContext = createContext(false);

export interface DialogProps {
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children: ReactNode;
}

export function Dialog({
  open: controlled,
  defaultOpen = false,
  onOpenChange,
  children,
}: DialogProps) {
  const [uncontrolled, setUncontrolled] = useState(defaultOpen);
  const open = controlled ?? uncontrolled;
  const setOpen = useCallback(
    (next: boolean) => {
      setUncontrolled(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );
  return (
    <RadixDialog.Root open={open} onOpenChange={setOpen}>
      <OpenContext value={open}>{children}</OpenContext>
    </RadixDialog.Root>
  );
}

export const DialogTrigger = RadixDialog.Trigger;
export const DialogClose = RadixDialog.Close;

export interface DialogContentProps {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  /** Accessible name of the close button, e.g. "Schließen". */
  readonly closeLabel: string;
  /** Buttons at the bottom, right-aligned. */
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
}

export function DialogContent({
  title,
  description,
  closeLabel,
  actions,
  children,
}: DialogContentProps) {
  const open = useContext(OpenContext);
  // A dialog opened by state (not by a Radix Trigger) must still give focus back to whatever opened it.
  const returnFocus = useReturnFocus();
  const reduce = useReducedMotion() ?? false;
  const base = reduce ? 0 : seconds(DURATION_MS.base);
  // Reduced motion: no movement and no fade, the dialog is simply there.
  const sheet = reduce
    ? { initial: false as const, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: 6 } };

  return (
    <AnimatePresence>
      {open ? (
        <RadixDialog.Portal forceMount>
          <RadixDialog.Overlay forceMount asChild>
            <m.div
              className={styles['overlay']}
              initial={{ opacity: 0 }}
              animate={{ opacity: 0.55 }}
              exit={{ opacity: 0 }}
              transition={{ duration: base, ease: EASE.out }}
            />
          </RadixDialog.Overlay>
          <RadixDialog.Content
            forceMount
            asChild
            {...returnFocus}
            {...(description ? {} : { 'aria-describedby': undefined })}
          >
            <m.div
              className={styles['content']}
              {...sheet}
              transition={{ duration: base, ease: EASE.out }}
            >
              <header className={styles['header']}>
                <RadixDialog.Title className={styles['title']}>{title}</RadixDialog.Title>
                <RadixDialog.Close asChild>
                  <Button
                    variant="quiet"
                    size="sm"
                    className={styles['close']}
                    aria-label={closeLabel}
                  >
                    <Icon name="close" size="sm" />
                  </Button>
                </RadixDialog.Close>
              </header>
              {description ? (
                <RadixDialog.Description className={styles['description']}>
                  {description}
                </RadixDialog.Description>
              ) : null}
              {children ? <div className={styles['body']}>{children}</div> : null}
              {actions ? <footer className={styles['actions']}>{actions}</footer> : null}
            </m.div>
          </RadixDialog.Content>
        </RadixDialog.Portal>
      ) : null}
    </AnimatePresence>
  );
}
