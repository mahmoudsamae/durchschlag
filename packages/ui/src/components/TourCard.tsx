'use client';

import * as RadixDialog from '@radix-ui/react-dialog';
import {
  type KeyboardEvent,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { Button } from './Button.js';
import { Icon } from './Icon.js';
import styles from './TourCard.module.css';

// One step of a guided tour (design.md): a card beside the part of the page it explains, which stays bright while the
// rest is dimmed. Radix supplies the focus trap, Escape and the aria wiring. The keyboard focus stays on "Weiter" from
// step to step, so the text is announced by a live region. Nothing moves by itself: there is no animation to turn off.

export interface TourCardLabels {
  /** "Schritt 2 von 7" */
  readonly progress: string;
  readonly next: string;
  readonly back: string;
  /** The last step's "next". */
  readonly finish: string;
  /** Accessible name of the close button. */
  readonly close: string;
}

export interface TourCardProps {
  readonly open: boolean;
  /** 0-based. */
  readonly step: number;
  readonly steps: number;
  readonly title: string;
  readonly labels: TourCardLabels;
  /** What the step points at. Null: nothing on this page, the card stands in the middle. */
  readonly target: Element | null;
  readonly onNext: () => void;
  readonly onBack: () => void;
  /** Escape and the close button. */
  readonly onClose: () => void;
  /** Where the keyboard focus goes after the tour. */
  readonly returnFocus: () => HTMLElement | null;
  readonly children: ReactNode;
}

interface Box {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

const GAP = 12;
const EDGE = 16;
/** Below this width the card is a sheet at the bottom (the same limit as the app shell, 60rem). */
const NARROW = '(max-width: 60rem)';

/** Below the target if there is room, else above it, else beside it, else in the corner. Always inside the window. */
export function placeCard(
  target: Box,
  card: { readonly width: number; readonly height: number },
  view: { readonly width: number; readonly height: number },
): { readonly top: number; readonly left: number } {
  const clamp = (value: number, size: number, room: number): number =>
    Math.max(EDGE, Math.min(value, room - size - EDGE));
  const left = clamp(target.left, card.width, view.width);
  // Clamped as well: a target scrolled out of the window must not take the card with it.
  const below = Math.max(EDGE, target.top + target.height + GAP);
  if (below + card.height + EDGE <= view.height) return { top: below, left };
  const above = Math.min(target.top - GAP, view.height - EDGE) - card.height;
  if (above >= EDGE) return { top: above, left };
  const top = clamp(target.top, card.height, view.height);
  const right = target.left + target.width + GAP;
  if (right + card.width + EDGE <= view.width) return { top, left: right };
  const before = target.left - GAP - card.width;
  if (before >= EDGE) return { top, left: before };
  return { top: view.height - card.height - EDGE, left: view.width - card.width - EDGE };
}

export function TourCard({
  open,
  step,
  steps,
  title,
  labels,
  target,
  onNext,
  onBack,
  onClose,
  returnFocus,
  children,
}: TourCardProps) {
  const card = useRef<HTMLDivElement>(null);
  const nextButton = useRef<HTMLButtonElement>(null);
  const [spot, setSpot] = useState<Box | null>(null);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const bodyId = useId();
  const last = step === steps - 1;

  // Follows the target while the page scrolls, loads and changes its layout.
  useLayoutEffect(() => {
    if (!open || target === null) {
      setSpot(null);
      setPlace(null);
      return;
    }
    let frame = 0;
    const measure = () => {
      const r = target.getBoundingClientRect();
      // Detached, or hidden in the meantime: a ring around nothing would be worse than none.
      if (r.width === 0 && r.height === 0) {
        setSpot(null);
        setPlace(null);
        return;
      }
      const box = { top: r.top, left: r.left, width: r.width, height: r.height };
      setSpot(box);
      const own = card.current?.getBoundingClientRect();
      setPlace(
        own && !window.matchMedia(NARROW).matches
          ? placeCard(box, own, { width: window.innerWidth, height: window.innerHeight })
          : null,
      );
    };
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    const observer = new ResizeObserver(later);
    observer.observe(target);
    observer.observe(document.body);
    if (card.current) observer.observe(card.current);
    window.addEventListener('resize', later);
    window.addEventListener('scroll', later, { capture: true, passive: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', later);
      window.removeEventListener('scroll', later, { capture: true });
    };
  }, [open, target, step]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      onNext();
    } else if (event.key === 'ArrowLeft' && step > 0) {
      event.preventDefault();
      onBack();
    }
  };

  return (
    <RadixDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <RadixDialog.Portal>
        {spot ? (
          <div
            className={styles['spot']}
            data-testid="tour-spot"
            aria-hidden="true"
            style={{
              transform: `translate(${String(spot.left)}px, ${String(spot.top)}px)`,
              inlineSize: spot.width,
              blockSize: spot.height,
            }}
          />
        ) : (
          <div className={styles['dim']} aria-hidden="true" />
        )}
        <RadixDialog.Content
          ref={card}
          className={styles['card']}
          data-placed={place ? '' : undefined}
          data-testid="tour-card"
          style={place ? { insetBlockStart: place.top, insetInlineStart: place.left } : undefined}
          aria-describedby={bodyId}
          onKeyDown={onKeyDown}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            nextButton.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            returnFocus()?.focus();
          }}
          // A stray click beside the card must not end the tour for good.
          onInteractOutside={(event) => {
            event.preventDefault();
          }}
        >
          <RadixDialog.Close asChild>
            <Button variant="quiet" size="sm" className={styles['close']} aria-label={labels.close}>
              <Icon name="close" size="sm" />
            </Button>
          </RadixDialog.Close>
          <div className={styles['text']} aria-live="polite" aria-atomic="true">
            <p className={styles['progress']}>{labels.progress}</p>
            <RadixDialog.Title className={styles['title']}>{title}</RadixDialog.Title>
            <div id={bodyId} className={styles['body']}>
              {children}
            </div>
          </div>
          <div className={styles['actions']}>
            {/* Focusable on the first step too, so going back there does not lose the keyboard focus. */}
            <Button
              variant="secondary"
              className={styles['back']}
              aria-disabled={step === 0 ? true : undefined}
              onClick={() => {
                if (step > 0) onBack();
              }}
            >
              {labels.back}
            </Button>
            <Button ref={nextButton} onClick={onNext}>
              {last ? labels.finish : labels.next}
            </Button>
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
