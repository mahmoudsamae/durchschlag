import type { ReadStream } from 'node:fs';
import { Readable } from 'node:stream';

import { getExport, recordExportDownload } from '@durchschlag/db';

import { authorize, inTenant } from '../../../../../lib/auth/context';
import { intakeStorage, notFound } from '../../../../../lib/intake/server';
import { fileUrlSecret, verifyFileToken } from '../../../../../lib/intake/signing';
import { withRequest } from '../../../../../lib/observability/request';

// GET /api/invoices/exports/<exportId>?e=&s=: a finished export, only with a signed URL of scope `export`.

export const dynamic = 'force-dynamic';

const refused = (): Response =>
  new Response('Forbidden', { status: 403, headers: { 'Cache-Control': 'no-store' } });

export const GET = withRequest(
  '/api/invoices/exports/[exportId]',
  async (
    request: Request,
    { params }: { params: Promise<{ exportId: string }> },
  ): Promise<Response> => {
    const access = await authorize('invoice.export');
    if (!access.ok) return refused();
    const { exportId } = await params;
    const url = new URL(request.url);
    const check = verifyFileToken(
      fileUrlSecret(),
      access.member.tenantId,
      {
        documentId: exportId,
        expires: url.searchParams.get('e'),
        signature: url.searchParams.get('s'),
      },
      Math.floor(Date.now() / 1000),
      'export',
    );
    if (!check.ok) return refused();

    const found = await inTenant(access.member, (tx) => getExport(tx, exportId));
    if (!found || found.status !== 'ready' || !found.storageKey) return notFound();

    let stream: ReadStream;
    try {
      stream = intakeStorage().getStream(found.storageKey);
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
    await inTenant(access.member, (tx) => recordExportDownload(tx, found.id));
    const csv = found.kind === 'csv';
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      headers: {
        'Content-Type': csv ? 'text/csv; charset=utf-8' : 'application/zip',
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': `attachment; filename="${csv ? 'buchhaltung.csv' : 'gobd-export.zip'}"`,
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    });
  },
);
