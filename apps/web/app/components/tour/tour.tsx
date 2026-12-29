'use client';

import { TourCard } from '@durchschlag/ui';
import { usePathname, useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { legalNote } from '../../../content/legal-notes';
import { finishTourAction, tourPagesAction } from './actions';
import { reviewPane, type TourPages, type TourStep, type TourStepId, tourSteps } from './steps';
import styles from './tour.module.css';

// The guided tour lives in the app shell, so it survives the page changes it makes itself. A page only marks what a
// step can point at (`data-tour`). If the example is missing or the page does not show the part, the card stands in the
// middle and explains without pointing: the tour never gets stuck.

/** Where the pages come from and who remembers the end. The fixture page of the browser tests brings its own. */
export interface TourSource {
  readonly pages: () => Promise<TourPages>;
  readonly finish: () => Promise<void>;
}

const COMPANY: TourSource = { pages: tourPagesAction, finish: finishTourAction };

interface TourControl {
  /** Null: no tour here (signed out, or no company yet). */
  readonly start: (() => void) | null;
  readonly step: TourStepId | null;
  readonly register: (source: TourSource) => () => void;
  readonly autoStart: (key: string) => void;
}

const TourContext = createContext<TourControl>({
  start: null,
  step: null,
  register: () => () => {},
  autoStart: () => {},
});

export const useTour = (): TourControl => use(TourContext);

/** The pane of the review the tour needs right now, or null. */
export const useTourPane = (): 'original' | 'fields' | null => reviewPane(useTour().step);

interface Running {
  readonly source: TourSource;
  readonly steps: readonly TourStep[];
  readonly index: number;
}

export function TourProvider({
  available,
  children,
}: {
  /** A signed-in user with a company. */
  readonly available: boolean;
  readonly children: ReactNode;
}) {
  const [registered, setRegistered] = useState<TourSource | null>(null);
  const [running, setRunning] = useState<Running | null>(null);
  const busy = useRef(false);
  const shown = useRef(new Set<string>());
  const opener = useRef<Element | null>(null);
  const source = registered ?? (available ? COMPANY : null);

  const start = useCallback(async (from: TourSource) => {
    if (busy.current) return;
    busy.current = true;
    opener.current = document.activeElement;
    const pages = await from
      .pages()
      .catch(() => ({ start: '/', review: null, invoice: null, incoming: null }));
    setRunning({ source: from, steps: tourSteps(pages), index: 0 });
  }, []);

  const register = useCallback((next: TourSource) => {
    setRegistered(next);
    return () => {
      setRegistered((current) => (current === next ? null : current));
    };
  }, []);

  const end = () => {
    if (running === null) return;
    busy.current = false;
    setRunning(null);
    // If this fails the tour offers itself once more next time. That is not worth an error message.
    running.source.finish().catch(() => {});
  };

  const step = running?.steps[running.index]?.id ?? null;
  const control = useMemo<TourControl>(
    () => ({
      start: source === null ? null : () => void start(source),
      step,
      register,
      // The router may show a dashboard from its cache that still says "not seen yet": once per person and visit.
      autoStart: (key) => {
        if (source === null || shown.current.has(key)) return;
        shown.current.add(key);
        void start(source);
      },
    }),
    [source, step, start, register],
  );

  return (
    <TourContext value={control}>
      {children}
      {running ? (
        <TourRunner
          running={running}
          onMove={(index) => {
            setRunning({ ...running, index });
          }}
          onEnd={end}
          returnFocus={() => focusAfter(opener.current)}
        />
      ) : null}
    </TourContext>
  );
}

const visible = (el: Element): boolean => el.getClientRects().length > 0;

/** What had the focus before, if it is still there; else the help button, else the menu button on a phone. */
function focusAfter(opener: Element | null): HTMLElement | null {
  if (
    opener instanceof HTMLElement &&
    opener !== document.body &&
    opener.isConnected &&
    visible(opener)
  )
    return opener;
  return [...document.querySelectorAll<HTMLElement>('[data-tour-return]')].find(visible) ?? null;
}

const POLL_MS = 200;

function find(targets: readonly string[]): Element | null {
  for (const selector of targets) {
    const match = [...document.querySelectorAll(selector)].find(visible);
    if (match) return match;
  }
  return null;
}

/** Brings the target into the part of the window that the sticky header and the card leave free. */
function reveal(target: Element): void {
  const sheet = window.matchMedia('(max-width: 60rem)').matches;
  const top =
    (document.querySelector('[data-app-header]')?.getBoundingClientRect().bottom ?? 0) + MARGIN;
  const bottom = window.innerHeight * (sheet ? 0.4 : 1) - MARGIN;
  const r = target.getBoundingClientRect();
  // Taller than the free part: its beginning counts.
  if (r.top >= top - 1 && (r.bottom <= bottom + 1 || r.top <= top + 1)) return;
  const room = Math.max(0, bottom - top - r.height);
  window.scrollBy({ top: r.top - top - room / 2, behavior: 'instant' });
}

const MARGIN = 16;

function TourRunner({
  running,
  onMove,
  onEnd,
  returnFocus,
}: {
  readonly running: Running;
  readonly onMove: (index: number) => void;
  readonly onEnd: () => void;
  readonly returnFocus: () => HTMLElement | null;
}) {
  const t = useTranslations('tour');
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const [found, setFound] = useState<{ step: TourStep; element: Element } | null>(null);
  const { steps, index } = running;
  const step = steps[index];
  const href = step?.href ?? null;

  useEffect(() => {
    // Only when the step changes: a page that redirects away must not be asked for again and again.
    if (href !== null && href !== window.location.pathname) router.push(href);
  }, [href, router]);

  useEffect(() => {
    if (!step || (step.href !== null && step.href !== pathname)) return;
    let scrolls = 0;
    const look = () => {
      const element = find(step.targets);
      setFound((current) =>
        element === null
          ? null
          : current?.step === step && current.element === element
            ? current
            : { step, element },
      );
      // The page may still be loading and push the target away. A few corrections, then it is left alone.
      if (element && scrolls < 15) {
        scrolls += 1;
        reveal(element);
      }
    };
    look();
    const timer = setInterval(look, POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [step, pathname]);

  if (!step) return null;
  const note = step.note ? legalNote(step.note) : undefined;
  const last = index === steps.length - 1;
  return (
    <TourCard
      open
      step={index}
      steps={steps.length}
      title={t(`steps.${step.id}.title`)}
      labels={{
        progress: t('progress', { step: index + 1, steps: steps.length }),
        next: t('next'),
        back: t('back'),
        finish: t('finish'),
        close: t('close'),
      }}
      target={found?.step === step ? found.element : null}
      onNext={() => {
        if (last) onEnd();
        else onMove(index + 1);
      }}
      onBack={() => {
        onMove(index - 1);
      }}
      onClose={onEnd}
      returnFocus={returnFocus}
    >
      <p>{t(`steps.${step.id}.what`)}</p>
      <p className={styles['whyLine']}>{t(`steps.${step.id}.why`)}</p>
      {note ? (
        <p className={styles['norm']}>
          {t('source')}:{' '}
          <a
            href={note.url}
            target="_blank"
            rel="noopener noreferrer"
            title={note.text[locale === 'en' ? 'en' : 'de']}
          >
            {note.norm}
          </a>
        </p>
      ) : null}
    </TourCard>
  );
}

/** On the dashboard: starts the tour by itself for a person who has not seen it. */
export function TourAutoStart({ person }: { readonly person: string }) {
  const { autoStart } = useTour();
  useEffect(() => {
    autoStart(person);
  }, [autoStart, person]);
  return null;
}
