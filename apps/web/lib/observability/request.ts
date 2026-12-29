import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';

import { errorName } from '@durchschlag/core';
import { headers } from 'next/headers';

import { log } from './log';

// One id per request (ADR-0022): in every log line of the request, in the answer (X-Request-Id), and as trace_id in the
// jobs it creates. Made here, always: a value the client sends is ignored. Pages and server actions get it from proxy.ts
// through a request header; API routes, which the proxy must not touch, from `withRequest`.

export const REQUEST_ID_HEADER = 'x-request-id';
const REQUEST_ID = /^[0-9a-f]{32}$/;

export const newRequestId = (): string => randomBytes(16).toString('hex');

interface RequestScope {
  readonly id: string;
  failure: string | undefined;
}
const scope = new AsyncLocalStorage<RequestScope>();

/** The id of the current request; undefined outside of one. */
export async function requestId(): Promise<string | undefined> {
  const own = scope.getStore()?.id;
  if (own !== undefined) return own;
  try {
    const id = (await headers()).get(REQUEST_ID_HEADER);
    return id !== null && REQUEST_ID.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/** A route that answers a failure itself (500) says what it was: the class of the error, for the request's log line. */
export function noteFailure(error: unknown, code?: string): void {
  const store = scope.getStore();
  if (store) store.failure = code ?? errorName(error);
}

/**
 * Wraps every handler of app/api (a test checks that): request id, one log line with route pattern, status and the time
 * until the answer starts, and a plain 500 if the handler throws. `quiet` routes (health checks, asked every few
 * seconds) are only logged when they fail.
 */
export function withRequest<A extends unknown[]>(
  route: string,
  handler: (request: Request, ...rest: A) => Promise<Response>,
  { quiet = false }: { readonly quiet?: boolean } = {},
): (request: Request, ...rest: A) => Promise<Response> {
  return (request, ...rest) => {
    const store: RequestScope = { id: newRequestId(), failure: undefined };
    return scope.run(store, async () => {
      const started = performance.now();
      let response: Response;
      try {
        response = await handler(request, ...rest);
      } catch (error) {
        noteFailure(error);
        response = Response.json(
          { error: 'internal' },
          { status: 500, headers: { 'Cache-Control': 'no-store' } },
        );
      }
      const failed = response.status >= 500;
      if (failed || !quiet) {
        log(failed ? 'error' : 'info', 'request', {
          trace_id: store.id,
          method: request.method,
          route,
          status: response.status,
          duration_ms: Math.round(performance.now() - started),
          code: store.failure,
        });
      }
      response.headers.set(REQUEST_ID_HEADER, store.id);
      return response;
    });
  };
}
