import type { JobPayload, JobType } from '@durchschlag/core';
import type { Tx } from '@durchschlag/db';

/** What a handler gets. It reaches tenant data only through `withJob`, which row level security ties to the lease. */
export interface JobHandlerContext {
  readonly jobId: string;
  readonly tenantId: string;
  readonly type: JobType;
  readonly attempt: number;
  readonly traceId: string;
  readonly payload: JobPayload;
  /** Aborted when the lease is lost or the worker shuts down. Long handlers must stop when it fires. */
  readonly signal: AbortSignal;
  withJob<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}

/**
 * Handlers run at least once, so they must be idempotent (docs/security.md, automation principles): a job can run
 * again after a crash or a lost lease.
 */
export type JobHandler = (context: JobHandlerContext) => Promise<void>;

export type HandlerRegistry = Partial<Record<JobType, JobHandler>>;

/** A failure with a code that is safe to store and log. `retryable: false` sends the job straight to `dead`. */
export class JobError extends Error {
  constructor(
    readonly code: string,
    readonly retryable = true,
  ) {
    super(code);
    this.name = 'JobError';
  }
}

const SAFE_CODE = /^[A-Za-z][A-Za-z0-9_.-]{0,59}$/;

/** The only thing stored or logged about a failure: a JobError code, else the error class name, else "Error". */
export function errorCode(error: unknown): string {
  if (error instanceof JobError && SAFE_CODE.test(error.code)) return error.code;
  if (error instanceof Error && SAFE_CODE.test(error.name)) return error.name;
  return 'Error';
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

/** Demo handler for tests: does nothing, optionally for `delayMs` (ends early when aborted). */
export function createNoopHandler(delayMs = 0): JobHandler {
  return async ({ signal }) => {
    if (delayMs > 0) await sleep(delayMs, signal);
  };
}

export function defaultHandlers(
  options: {
    noopDelayMs?: number;
    convert?: JobHandler;
    extract?: JobHandler;
    validate?: JobHandler;
    render_artifacts?: JobHandler;
    export?: JobHandler;
    billing_sync?: JobHandler;
    receive?: JobHandler;
    incoming_validate?: JobHandler;
  } = {},
): HandlerRegistry {
  return {
    noop: createNoopHandler(options.noopDelayMs ?? 0),
    ...(options.convert ? { convert: options.convert } : {}),
    ...(options.extract ? { extract: options.extract } : {}),
    ...(options.validate ? { validate: options.validate } : {}),
    ...(options.render_artifacts ? { render_artifacts: options.render_artifacts } : {}),
    ...(options.export ? { export: options.export } : {}),
    ...(options.billing_sync ? { billing_sync: options.billing_sync } : {}),
    ...(options.receive ? { receive: options.receive } : {}),
    ...(options.incoming_validate ? { incoming_validate: options.incoming_validate } : {}),
  };
}
