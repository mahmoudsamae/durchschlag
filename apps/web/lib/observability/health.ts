import { createHash, timingSafeEqual } from 'node:crypto';

import { queueHealth, sharedDb, type QueueHealth } from '@durchschlag/db';
import { localServices } from '@durchschlag/einvoice';

// "Can this installation do its work right now?" (ADR-0022). The public answer names what is down and nothing else: no
// numbers, no versions, no addresses. Numbers are for whoever holds HEALTH_TOKEN. The result is kept for some seconds
// and asked for only once at a time, so nobody can use the open address to put load on the validators.

export const CHECK_NAMES = ['database', 'queue', 'kosit', 'mustang', 'gotenberg'] as const;
export type CheckName = (typeof CHECK_NAMES)[number];

/** A job that waits longer than this means: the worker is dead or stuck. */
export const MAX_QUEUE_AGE_SECONDS = 300;
const TIMEOUT_MS = 2_000;
const CACHE_MS = 5_000;
const MIN_TOKEN_LENGTH = 32;

export interface Health {
  readonly ready: boolean;
  readonly checks: Readonly<Record<CheckName, 'up' | 'down'>>;
  readonly queue: QueueHealth | null;
  readonly latencyMs: Readonly<Partial<Record<CheckName, number>>>;
}

export interface HealthProbes {
  readonly queue: () => Promise<QueueHealth>;
  readonly kosit: (signal: AbortSignal) => Promise<unknown>;
  readonly mustang: (signal: AbortSignal) => Promise<unknown>;
  readonly gotenberg: (signal: AbortSignal) => Promise<unknown>;
}

/** The service answers over HTTP. What it says is not read. */
const reach =
  (url: string) =>
  async (signal: AbortSignal): Promise<void> => {
    const response = await fetch(url, { signal, redirect: 'manual', cache: 'no-store' });
    await response.body?.cancel();
    if (response.status >= 500) throw new Error('unhealthy');
  };

export function defaultProbes(): HealthProbes {
  const { kosit, mustang, gotenberg } = localServices();
  const at = (base: string, path: string) => reach(new URL(path, base).href);
  return {
    queue: () => sharedDb().withAnonymous(queueHealth),
    kosit: at(kosit.baseUrl, '/'),
    mustang: at(mustang.baseUrl, '/health'),
    gotenberg: at(gotenberg.baseUrl, '/health'),
  };
}

interface Outcome<T> {
  readonly value: T | null;
  readonly up: boolean;
  readonly ms: number;
}

async function within<T>(
  work: (signal: AbortSignal) => Promise<T>,
  ms: number,
): Promise<Outcome<T>> {
  const started = performance.now();
  const abort = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  try {
    const value = await Promise.race([
      work(abort.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('timeout'));
        }, ms);
      }),
    ]);
    return { value, up: true, ms: Math.round(performance.now() - started) };
  } catch {
    return { value: null, up: false, ms: Math.round(performance.now() - started) };
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

export async function checkHealth(probes: HealthProbes, timeoutMs = TIMEOUT_MS): Promise<Health> {
  const [db, kosit, mustang, gotenberg] = await Promise.all([
    within(probes.queue, timeoutMs),
    within(probes.kosit, timeoutMs),
    within(probes.mustang, timeoutMs),
    within(probes.gotenberg, timeoutMs),
  ]);
  const word = (up: boolean) => (up ? 'up' : 'down');
  const checks = {
    database: word(db.up),
    // Unknown while the database is away: not reported as fine.
    queue: word(db.value !== null && db.value.oldestSeconds <= MAX_QUEUE_AGE_SECONDS),
    kosit: word(kosit.up),
    mustang: word(mustang.up),
    gotenberg: word(gotenberg.up),
  } as const;
  return {
    ready: Object.values(checks).every((c) => c === 'up'),
    checks,
    queue: db.value,
    latencyMs: {
      database: db.ms,
      kosit: kosit.ms,
      mustang: mustang.ms,
      gotenberg: gotenberg.ms,
    },
  };
}

/** One check at a time, and its answer for the next seconds. */
export function cachedHealth(
  check: () => Promise<Health>,
  now: () => number = () => performance.now(),
): () => Promise<Health> {
  let last: { at: number; health: Health } | undefined;
  let running: Promise<Health> | undefined;
  return () => {
    if (last && now() - last.at < CACHE_MS) return Promise.resolve(last.health);
    running ??= check()
      .then((health) => {
        last = { at: now(), health };
        return health;
      })
      .finally(() => {
        running = undefined;
      });
    return running;
  };
}

type Env = Readonly<Record<string, string | undefined>>;

/** Stops the server at the start when HEALTH_TOKEN is set but easy to guess. Names the key, never the value. */
export function assertHealthConfig(env: Env): void {
  const token = env['HEALTH_TOKEN'];
  if (token && token.length < MIN_TOKEN_LENGTH)
    throw new Error(`HEALTH_TOKEN must have at least ${String(MIN_TOKEN_LENGTH)} characters`);
}

const digest = (text: string): Buffer => createHash('sha256').update(text).digest();

/** `Authorization: Bearer <HEALTH_TOKEN>`. Without a configured token nobody sees the numbers. */
export function maySeeDetails(authorization: string | null, env: Env): boolean {
  const token = env['HEALTH_TOKEN'];
  if (!token || token.length < MIN_TOKEN_LENGTH) return false;
  return timingSafeEqual(digest(authorization ?? ''), digest(`Bearer ${token}`));
}
