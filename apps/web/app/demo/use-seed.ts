'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

import type { SeedProgress } from '../../lib/demo/seed';
import { advanceSeedAction } from './actions';

const PAUSE_MS = 1_000;
const PAUSE_AFTER_ERROR_MS = 5_000;

/**
 * Asks the server for the next step until the sandbox is ready, one request at a time. `whenReady`: where to go
 * then, or null to render the current page again with what is new.
 */
export function useSeed(
  active: boolean,
  whenReady: string | null,
): { readonly progress: SeedProgress | null; readonly failing: boolean } {
  const router = useRouter();
  const [progress, setProgress] = useState<SeedProgress | null>(null);
  const [failing, setFailing] = useState(false);

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const step = async () => {
      const next = await advanceSeedAction().catch(() => null);
      if (stopped) return;
      setFailing(next === null);
      if (next) setProgress(next);
      if (next?.state === 'ready') {
        if (whenReady === null) router.refresh();
        else router.replace(whenReady);
        return;
      }
      timer = setTimeout(() => void step(), next === null ? PAUSE_AFTER_ERROR_MS : PAUSE_MS);
    };
    void step();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [active, whenReady, router]);

  return { progress, failing };
}
