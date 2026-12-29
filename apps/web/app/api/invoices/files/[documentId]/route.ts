import type { ReadStream } from 'node:fs';
import { Readable } from 'node:stream';

import { readDocument } from '@durchschlag/db';

import { authorize, inTenant } from '../../../../../lib/auth/context';
import { uploadsRequested } from '../../../../../lib/intake/config';
import { intakeStorage, notFound } from '../../../../../lib/intake/server';
import { fileUrlSecret, verifyFileToken } from '../../../../../lib/intake/signing';
import { reviewPdfKey } from '../../../../../lib/intake/storage';
import { withRequest } from '../../../../../lib/observability/request';

// GET /api/invoices/files/<documentId>?e=<expiry>&s=<signature>: the review PDF of a document of the signed-in
// member's company, only with a valid signed URL made for that company (ADR-0013).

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

export const GET = withRequest(
  '/api/invoices/files/[documentId]',
  async (
    request: Request,
    { params }: { params: Promise<{ documentId: string }> },
  ): Promise<Response> => {
    if (!uploadsRequested(process.env)) return notFound();
    const access = await authorize('invoice.read');
    if (!access.ok) return refused();
    const { documentId } = await params;
    const url = new URL(request.url);
    const check = verifyFileToken(
      fileUrlSecret(),
      access.member.tenantId,
      { documentId, expires: url.searchParams.get('e'), signature: url.searchParams.get('s') },
      Math.floor(Date.now() / 1000),
    );
    if (!check.ok) return refused();

    const document = await inTenant(access.member, (tx) => readDocument(tx, documentId));
    if (!document) return notFound();
    let stream: ReadStream;
    try {
      stream = intakeStorage().getStream(reviewPdfKey(document.storageKey, document.mime));
      const opening = stream;
      await new Promise<void>((resolve, reject) => {
        opening.once('open', () => {
          resolve();
        });
        opening.once('error', reject);
      });
    } catch {
      return notFound();
    }
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      headers: PDF_HEADERS,
    });
  },
);
