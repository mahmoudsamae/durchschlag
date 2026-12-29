import type { ReadStream } from 'node:fs';
import { Readable } from 'node:stream';

import { getArtifact, getInvoice, recordDownload } from '@durchschlag/db';

import { authorize, inTenant } from '../../../../../lib/auth/context';
import { intakeStorage, notFound } from '../../../../../lib/intake/server';
import { fileUrlSecret, verifyFileToken } from '../../../../../lib/intake/signing';
import { withRequest } from '../../../../../lib/observability/request';

// GET /api/invoices/artifacts/<artifactId>?e=<expiry>&s=<signature>: a final XML or PDF of a finalized invoice, only
// with a signed URL of scope `artifact` made for the signed-in member's company, valid 5 minutes (ADR-0013, ADR-0017).
// The page makes the URL when the person clicks. Serving the file is the download: it is written to the audit log.
// The type is fixed by what the archive recorded, never sniffed; the file is an attachment under a name made from
// the invoice number (which the database restricts to letters, digits and dashes).

export const dynamic = 'force-dynamic';

const TYPES = { xml: 'application/xml; charset=utf-8', pdf: 'application/pdf' } as const;

const refused = (): Response =>
  new Response('Forbidden', { status: 403, headers: { 'Cache-Control': 'no-store' } });

export const GET = withRequest(
  '/api/invoices/artifacts/[artifactId]',
  async (
    request: Request,
    { params }: { params: Promise<{ artifactId: string }> },
  ): Promise<Response> => {
    const access = await authorize('invoice.export');
    if (!access.ok) return refused();
    const { artifactId } = await params;
    const url = new URL(request.url);
    const check = verifyFileToken(
      fileUrlSecret(),
      access.member.tenantId,
      {
        documentId: artifactId,
        expires: url.searchParams.get('e'),
        signature: url.searchParams.get('s'),
      },
      Math.floor(Date.now() / 1000),
      'artifact',
    );
    // Tampered, expired, made for another company or for another kind of file: one answer, no hint which.
    if (!check.ok) return refused();

    const found = await inTenant(access.member, async (tx) => {
      const artifact = await getArtifact(tx, artifactId);
      const invoice = artifact ? await getInvoice(tx, artifact.invoiceId) : null;
      return artifact && invoice?.invoiceNumber
        ? { artifact, number: invoice.invoiceNumber }
        : null;
    });
    if (!found) return notFound();

    let stream: ReadStream;
    try {
      stream = intakeStorage().getStream(found.artifact.storageKey);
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
    await inTenant(access.member, (tx) => recordDownload(tx, found.artifact.id));
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      headers: {
        'Content-Type': TYPES[found.artifact.kind],
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': `attachment; filename="${found.number}.${found.artifact.kind}"`,
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    });
  },
);
