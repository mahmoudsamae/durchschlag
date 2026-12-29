import { errorName } from '@durchschlag/core';

import type { Logger } from './log.js';

// Dead man's switch (ADR-0022): the worker calls a URL every minute (Healthchecks style). When the calls stop, the service
// behind the URL raises the alarm, so it also works when the whole server is gone. The call is only made while the worker
// really reaches its queue: a process that is alive but stuck goes silent too.
//
// Whoever knows the URL can fake the sign of life, so it is a secret: never logged, not even in an error.

/** Longer without contact to the queue than this: no call. The runner polls far more often. */
export const QUEUE_SILENCE_MS = 60_000;

export interface HeartbeatOptions {
  readonly url: string;
  /** Milliseconds since the queue last answered. */
  readonly sinceContact: () => number;
  readonly workerId: string;
  readonly log: Logger;
  readonly timeoutMs?: number;
}

/** One call. A failure is logged and not repeated: the next minute is the retry. Never throws. */
export async function beat(options: HeartbeatOptions): Promise<'sent' | 'silent' | 'failed'> {
  const { url, sinceContact, workerId, log, timeoutMs = 10_000 } = options;
  if (sinceContact() > QUEUE_SILENCE_MS) {
    log('error', 'heartbeat withheld', { worker_id: workerId, code: 'queue_unreachable' });
    return 'silent';
  }
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
    await response.body?.cancel();
    if (response.ok) return 'sent';
    log('warn', 'heartbeat failed', {
      worker_id: workerId,
      code: 'http_error',
      status: response.status,
    });
  } catch (error) {
    log('warn', 'heartbeat failed', { worker_id: workerId, code: errorName(error) });
  }
  return 'failed';
}
