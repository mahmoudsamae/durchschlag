import { type NextRequest, NextResponse } from 'next/server';

import { log } from './lib/observability/log';
import { newRequestId, REQUEST_ID_HEADER } from './lib/observability/request';
import { pageRoute } from './lib/observability/routes';

// Gives every page and server action its request id and one log line (ADR-0022). It decides nothing: sign-in and rights
// are checked where the data is read (lib/auth/context.ts).
//
// NOT for /api: Next.js buffers the body of every request that passes the proxy and cuts it at 10 MB, which would break
// the streamed uploads and the signature check of the Stripe webhook. Those routes use `withRequest`.

export function proxy(request: NextRequest): NextResponse {
  const id = newRequestId();
  const forwarded = new Headers(request.headers);
  forwarded.set(REQUEST_ID_HEADER, id);
  log('info', 'page', {
    trace_id: id,
    method: request.method,
    route: pageRoute(request.nextUrl.pathname),
  });
  const response = NextResponse.next({ request: { headers: forwarded } });
  response.headers.set(REQUEST_ID_HEADER, id);
  return response;
}

export const config = {
  // Everything but /api, the files of the build and those in public/. Named one by one: a pattern like "has a dot" would
  // also leave out pages with odd ids.
  matcher: ['/((?!api/|_next/|pdfjs/|favicon\\.ico$|demo/[^/]+\\.(?:pdf|json)$).*)'],
};
