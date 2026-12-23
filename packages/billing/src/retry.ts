// Retries of Stripe calls (AGENTS.md rule 9). The SDK's own retries are switched off: it does not retry a 429 unless
// the response asks for it. Every POST carries an idempotency key, so a repeated call never does the work twice.

export interface RetryOptions {
  readonly attempts?: number;
  readonly baseMs?: number;
  readonly maxMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
}

interface HttpLikeError {
  readonly statusCode?: number;
  readonly type?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

/** 429, 5xx and a connection that failed. Everything else is an answer, not a hiccup. */
export function isRetryable(error: unknown): boolean {
  const e = error as HttpLikeError | null;
  if (e?.type === 'StripeConnectionError') return true;
  return e?.statusCode === 429 || (e?.statusCode !== undefined && e.statusCode >= 500);
}

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export async function withRetry<T>(call: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const { attempts = 4, baseMs = 300, maxMs = 5_000, sleep = wait, random = Math.random } = options;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call();
    } catch (error) {
      if (attempt >= attempts || !isRetryable(error)) throw error;
      const asked = Number((error as HttpLikeError).headers?.['retry-after']);
      const backoff = Math.min(baseMs * 2 ** (attempt - 1), maxMs) * (0.5 + random() * 0.5);
      await sleep(
        Number.isFinite(asked) && asked > 0 ? Math.min(asked * 1000, 2 * maxMs) : backoff,
      );
    }
  }
}
