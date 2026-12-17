import type { ReadStream } from 'node:fs';
import { Readable } from 'node:stream';

import { readDocument } from '@durchschlag/db';

import { uploadsEnabled } from '../../../../lib/intake/config';
import { intakeDeps, notFound, requestTenant } from '../../../../lib/intake/server';
import { fileUrlSecret, verifyFileToken } from '../../../../lib/intake/signing';
import { reviewPdfKey } from '../../../../lib/intake/storage';

// GET /api/files/<documentId>?e=<expiry>&s=<signature>: the review PDF of a document, only with a valid signed URL
// for the tenant of the request (ADR-0013). The response type is fixed, never sniffed and never taken from the
// upload: always application/pdf, shown inline under a fixed name, sandboxed when opened directly, not cached.

export const dynamic = 'force-dynamic';

const PDF_HEADERS = {
  'Content-Type': 'application/pdf',
  'X-Content-Type-Options': 'nosniff',
  'Content-Disposition': 'inline; filename="dokument.pdf"',
  'Cache-Control': 'private, no-store',
  'Content-Security-Policy': "sandbox; default-src 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
} as const;

const refused = (): Response =>
  new Response('Forbidden', { status: 403, headers: { 'Cache-Control': 'no-store' } });

export async function GET(
  request: Request,
  { params }: { params: Promise<{ documentId: string }> },
): Promise<Response> {
  if (!uploadsEnabled(process.env)) return notFound();
  const { documentId } = await params;
  const url = new URL(request.url);
  const check = verifyFileToken(
    fileUrlSecret(),
    requestTenant().tenantId,
    { documentId, expires: url.searchParams.get('e'), signature: url.searchParams.get('s') },
    Math.floor(Date.now() / 1000),
  );
  // Tampered, expired or made for another tenant: one answer, no hint which.
  if (!check.ok) return refused();

  const deps = intakeDeps();
  const document = await deps.withTenant((tx) => readDocument(tx, documentId));
  if (!document) return notFound();
  let stream: ReadStream;
  try {
    stream = deps.storage.getStream(reviewPdfKey(document.storageKey, document.mime));
    const opening = stream;
    await new Promise<void>((resolve, reject) => {
      opening.once('open', () => {
        resolve();
      });
      opening.once('error', reject);
    });
  } catch {
    return notFound(); // not converted yet
  }
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
    headers: PDF_HEADERS,
  });
}
