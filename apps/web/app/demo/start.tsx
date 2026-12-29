'use client';

import { Button, Icon } from '@durchschlag/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

import { startDemoAction, type StartState } from './actions';
import styles from './demo.module.css';

// The start button with the bot check of Cloudflare. Their script loads only after the click, so opening the page
// sends nothing to them. What the widget returns is only passed on: the server asks Cloudflare whether it is true.

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const LOAD_LIMIT_MS = 15_000;

interface Turnstile {
  render(element: HTMLElement, options: Record<string, unknown>): string | undefined;
  remove(id: string): void;
}
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

let loading: Promise<Turnstile> | undefined;
function loadTurnstile(): Promise<Turnstile> {
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const fail = () => {
      script.remove();
      loading = undefined; // the next click tries again
      reject(new Error('turnstile did not load'));
    };
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => {
      if (window.turnstile) resolve(window.turnstile);
      else fail();
    };
    script.onerror = fail;
    setTimeout(() => {
      if (!window.turnstile) fail();
    }, LOAD_LIMIT_MS);
    document.head.append(script);
  });
  return loading;
}

type Phase = 'idle' | 'checking' | 'starting';
type Problem = StartState['error'] | 'blocked';

export function DemoStart({
  siteKey,
  action,
  restart = false,
}: {
  readonly siteKey: string;
  /** Matches what the server compares (lib/demo/turnstile.ts). */
  readonly action: string;
  /** "Neu starten" in a running sandbox. */
  readonly restart?: boolean;
}) {
  const t = useTranslations('demo.start');
  const locale = useLocale();
  const [phase, setPhase] = useState<Phase>('idle');
  const [problem, setProblem] = useState<Problem | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | undefined>(undefined);

  const reset = () => {
    if (widget.current !== undefined) window.turnstile?.remove(widget.current);
    widget.current = undefined;
  };
  useEffect(() => reset, []);

  const stop = (why: Problem) => {
    reset(); // a token works once: every attempt gets a new widget
    setProblem(why);
    setPhase('idle');
  };

  const start = async () => {
    setProblem(null);
    setPhase('checking');
    try {
      const turnstile = await loadTurnstile();
      if (!box.current) return;
      reset();
      widget.current = turnstile.render(box.current, {
        sitekey: siteKey,
        action,
        language: locale,
        size: 'flexible',
        appearance: 'interaction-only',
        retry: 'never',
        callback: (token: string) => {
          setPhase('starting');
          // Success is a redirect; the action only returns when it did not start.
          startDemoAction(token).then(
            (state) => {
              stop(state.error);
            },
            () => {
              stop('failed');
            },
          );
        },
        'error-callback': () => {
          stop('check-failed');
          return true;
        },
        'timeout-callback': () => {
          stop('check-failed');
        },
      });
    } catch {
      stop('blocked');
    }
  };

  return (
    <div className={styles['launch']}>
      <Button
        variant={restart ? 'secondary' : 'primary'}
        size={restart ? 'sm' : 'md'}
        disabled={phase !== 'idle'}
        onClick={() => {
          void start();
        }}
      >
        {restart ? t('restart') : t('button')}
      </Button>
      <div ref={box} className={styles['widget']} />
      <div role="status" aria-live="polite" className={styles['status']}>
        {phase === 'checking' && <p>{t('checking')}</p>}
        {phase === 'starting' && <p>{t('starting')}</p>}
        {problem && (
          <p className={styles['error']}>
            <Icon name="warning" size="sm" />
            {t(`errors.${problem}`)}
          </p>
        )}
      </div>
    </div>
  );
}
