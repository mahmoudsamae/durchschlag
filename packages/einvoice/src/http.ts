// HTTP for the three internal services (KoSIT, Mustang wrapper, Gotenberg). Each call has a timeout, a request size
// limit and a response size limit, and is retried with exponential backoff on 429 and 5xx only (AGENTS.md rule 9).
// Every call here is a pure function of its input (validate, render), so a retry cannot duplicate a side effect.
// 4xx other than 429 is an answer, not a failure: KoSIT's 406 means "invoice rejected" and is never retried.
// Network errors and timeouts are not retried either: a timeout on a 1-OCPU server usually means overload, and
// retrying it would multiply the load.

export type FetchFn = (input: string, init: RequestInit) => Promise<Response>;

export interface HttpOptions {
  readonly fetch?: FetchFn;
  /** Per attempt, in ms. */
  readonly timeoutMs?: number;
  /** Attempts in total (1 = no retry). */
  readonly attempts?: number;
  /** First backoff delay in ms; doubles per retry, plus up to 25 % jitter. */
  readonly backoffMs?: number;
  readonly maxRequestBytes?: number;
  readonly maxResponseBytes?: number;
  /** Aborts the call from outside (for example: the worker lost its job lease). Counts as a timeout, not retried. */
  readonly signal?: AbortSignal;
  /** Injected for tests. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
}

export interface HttpResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly body: Uint8Array;
  readonly attempts: number;
}

export type HttpErrorCode =
  'timeout' | 'network' | 'request-too-large' | 'response-too-large' | 'retries-exhausted';

export interface HttpError {
  readonly kind: 'http';
  readonly code: HttpErrorCode;
  readonly service: string;
  /** Last HTTP status, when there was one. */
  readonly status?: number;
  readonly attempts: number;
  readonly message: string;
}

const MiB = 1024 * 1024;
export const HTTP_DEFAULTS = {
  timeoutMs: 30_000,
  attempts: 3,
  backoffMs: 250,
  maxRequestBytes: 20 * MiB,
  maxResponseBytes: 20 * MiB,
} as const;

const realSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export const isRetryable = (status: number): boolean => status === 429 || status >= 500;

/** Byte size of a request body; FormData is measured by its file and string parts. */
function bodySize(body: Uint8Array | string | FormData): number {
  if (typeof body === 'string') return new TextEncoder().encode(body).byteLength;
  if (body instanceof Uint8Array) return body.byteLength;
  let size = 0;
  for (const [, value] of body.entries()) {
    size += typeof value === 'string' ? new TextEncoder().encode(value).byteLength : value.size;
  }
  return size;
}

/** Reads the body up to `limit` bytes; one byte more aborts the read. */
async function readLimited(res: Response, limit: number): Promise<Uint8Array | 'too-large'> {
  const declared = Number(res.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > limit) {
    await res.body?.cancel();
    return 'too-large';
  }
  if (res.body === null) return new Uint8Array(0);
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return 'too-large';
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export async function request(
  service: string,
  url: string,
  init: {
    method: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: Uint8Array | string | FormData;
  },
  options: HttpOptions = {},
): Promise<{ ok: true; value: HttpResponse } | { ok: false; error: HttpError }> {
  const fetchFn = options.fetch ?? ((input, i) => fetch(input, i));
  const sleep = options.sleep ?? realSleep;
  const random = options.random ?? Math.random;
  const attempts = Math.max(1, options.attempts ?? HTTP_DEFAULTS.attempts);
  const timeoutMs = options.timeoutMs ?? HTTP_DEFAULTS.timeoutMs;
  const backoffMs = options.backoffMs ?? HTTP_DEFAULTS.backoffMs;
  const maxRequest = options.maxRequestBytes ?? HTTP_DEFAULTS.maxRequestBytes;
  const maxResponse = options.maxResponseBytes ?? HTTP_DEFAULTS.maxResponseBytes;
  const fail = (code: HttpErrorCode, attempt: number, message: string, status?: number) => ({
    ok: false as const,
    error: {
      kind: 'http' as const,
      code,
      service,
      attempts: attempt,
      message,
      ...(status === undefined ? {} : { status }),
    },
  });

  if (init.body !== undefined && bodySize(init.body) > maxRequest) {
    return fail(
      'request-too-large',
      0,
      `${service}: request body exceeds ${String(maxRequest)} bytes`,
    );
  }

  let lastStatus: number | undefined;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (attempt > 1) {
      const base = backoffMs * 2 ** (attempt - 2);
      await sleep(Math.round(base + base * 0.25 * random()));
    }
    let res: Response;
    try {
      res = await fetchFn(url, {
        method: init.method,
        ...(init.headers === undefined ? {} : { headers: init.headers }),
        // Uint8Array is a valid body at runtime; Node's typings want a view of a plain ArrayBuffer.
        ...(init.body === undefined ? {} : { body: init.body as NonNullable<RequestInit['body']> }),
        signal: options.signal
          ? AbortSignal.any([AbortSignal.timeout(timeoutMs), options.signal])
          : AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const name = e instanceof Error ? e.name : '';
      if (name === 'TimeoutError' || name === 'AbortError') {
        return fail('timeout', attempt, `${service}: no answer within ${String(timeoutMs)} ms`);
      }
      return fail('network', attempt, `${service}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (isRetryable(res.status)) {
      lastStatus = res.status;
      await res.body?.cancel();
      continue;
    }
    let body: Uint8Array | 'too-large';
    try {
      body = await readLimited(res, maxResponse);
    } catch (e) {
      const name = e instanceof Error ? e.name : '';
      if (name === 'TimeoutError' || name === 'AbortError') {
        return fail('timeout', attempt, `${service}: no answer within ${String(timeoutMs)} ms`);
      }
      return fail('network', attempt, `${service}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (body === 'too-large') {
      return fail(
        'response-too-large',
        attempt,
        `${service}: response exceeds ${String(maxResponse)} bytes`,
        res.status,
      );
    }
    return {
      ok: true,
      value: { status: res.status, headers: res.headers, body, attempts: attempt },
    };
  }
  return fail(
    'retries-exhausted',
    attempts,
    `${service}: HTTP ${String(lastStatus)} after ${String(attempts)} attempts`,
    lastStatus,
  );
}
