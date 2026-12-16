'use client';

import * as RadixToast from '@radix-ui/react-toast';
import { AnimatePresence, useReducedMotion } from 'motion/react';
import * as m from 'motion/react-m';
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { DURATION_MS, EASE, seconds } from '../motion.js';
import { cx } from './cx.js';
import { Icon, type IconName } from './Icon.js';
import styles from './Toast.module.css';

export type ToastTone = 'info' | 'success' | 'danger';

export interface ToastMessage {
  readonly title: string;
  readonly description?: string;
  readonly tone?: ToastTone;
  /**
   * Visual only: screen readers do not hear it. For a toast that repeats what the page already announced in
   * its own live region, so the message is not read twice.
   */
  readonly silent?: boolean;
}

interface ToastApi {
  readonly show: (message: ToastMessage) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

const TONE_ICON: Record<ToastTone, IconName> = {
  info: 'info',
  success: 'check',
  danger: 'warning',
};

/** Shows a toast from anywhere below `<ToastProvider>`. */
export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error('useToast must be used inside <ToastProvider>');
  return api;
}

export interface ToastProviderProps {
  readonly children: ReactNode;
  /** Announced before each toast, e.g. "Hinweis". */
  readonly label: string;
  /** Name of the toast region; "{hotkey}" is replaced by the shortcut (F8). */
  readonly viewportLabel: string;
  /** Accessible name of the close button. */
  readonly closeLabel: string;
  readonly duration?: number;
}

interface Entry extends ToastMessage {
  readonly id: number;
}

export function ToastProvider({
  children,
  label,
  viewportLabel,
  closeLabel,
  duration = 6000,
}: ToastProviderProps) {
  const [entries, setEntries] = useState<readonly Entry[]>([]);
  const nextId = useRef(0);
  const reduce = useReducedMotion() ?? false;
  const show = useCallback((message: ToastMessage) => {
    nextId.current += 1;
    const id = nextId.current;
    setEntries((list) => [...list, { ...message, id }]);
  }, []);
  const api = useMemo(() => ({ show }), [show]);
  // Slides in from the right edge (bottom right); with reduced motion it is simply there.
  const slip = reduce
    ? { initial: false as const, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : {
        initial: { opacity: 0, x: 32 },
        animate: { opacity: 1, x: 0 },
        exit: { opacity: 0, x: 32 },
      };

  return (
    <ToastContext value={api}>
      <RadixToast.Provider label={label} duration={duration} swipeDirection="right">
        {children}
        <AnimatePresence initial={false}>
          {entries.map((entry) => {
            const tone = entry.tone ?? 'info';
            return (
              // Always open while listed; closing removes the entry, and AnimatePresence plays the exit.
              <RadixToast.Root
                key={entry.id}
                asChild
                forceMount
                open
                onOpenChange={(open) => {
                  if (!open) setEntries((list) => list.filter((e) => e.id !== entry.id));
                }}
              >
                <m.li
                  className={cx(styles['toast'], styles[tone])}
                  {...slip}
                  transition={{ duration: reduce ? 0 : seconds(DURATION_MS.base), ease: EASE.out }}
                >
                  <Icon name={TONE_ICON[tone]} className={styles['icon']} />
                  <div
                    className={styles['text']}
                    // Radix reads the toast aloud from its text, skipping nodes marked like this.
                    {...(entry.silent ? { 'data-radix-toast-announce-exclude': '' } : {})}
                  >
                    <RadixToast.Title className={styles['title']}>{entry.title}</RadixToast.Title>
                    {entry.description ? (
                      <RadixToast.Description className={styles['description']}>
                        {entry.description}
                      </RadixToast.Description>
                    ) : null}
                  </div>
                  <RadixToast.Close className={styles['close']} aria-label={closeLabel}>
                    <Icon name="close" size="sm" />
                  </RadixToast.Close>
                </m.li>
              </RadixToast.Root>
            );
          })}
        </AnimatePresence>
        <RadixToast.Viewport className={styles['viewport']} label={viewportLabel} />
      </RadixToast.Provider>
    </ToastContext>
  );
}
