import type { ReadStream } from 'node:fs';
import { Readable } from 'node:stream';

import { INTAKE_MIME } from '@durchschlag/core';
import { getIncoming, latestIncomingValidation, recordIncomingDownload } from '@durchschlag/db';

import { authorize, inTenant } from '../../../../../../lib/auth/context';
import { INCOMING_FILE_KINDS } from '../../../../../../lib/incoming/urls';
import { intakeStorage, notFound } from '../../../../../../lib/intake/server';
import { fileUrlSecret, verifyFileToken } from '../../../../../../lib/intake/signing';
import { withRequest } from '../../../../../../lib/observability/request';

// GET /api/incoming/files/<id>/<original|xml|report>?e=&s=: a received file exactly as it was stored, only with a
// signed URL of that kind for the signed-in member's company (ADR-0021). A file from outside is never shown by the
// browser: always an attachment, under a name made from our id, sandboxed, never sniffed. Audit-logged.

export const dynamic = 'force-dynamic';

const refused = (): Response =>
  new Response('Forbidden', { status: 403, headers: { 'Cache-Control': 'no-store' } });

export const GET = withRequest(
  '/api/incoming/files/[incomingId]/[kind]',
  async (
    request: Request,
    { params }: { params: Promise<{ incomingId: string; kind: string }> },
  ): Promise<Response> => {
    const access = await authorize('incoming.export');
    if (!access.ok) return refused();
    const { incomingId, kind: asked } = await params;
    const kind = INCOMING_FILE_KINDS.find((k) => k === asked);
    if (!kind) return notFound();
    const url = new URL(request.url);
    const check = verifyFileToken(
      fileUrlSecret(),
      access.member.tenantId,
      {
        documentId: incomingId,
        expires: url.searchParams.get('e'),
        signature: url.searchParams.get('s'),
      },
      Math.floor(Date.now() / 1000),
      `incoming-${kind}`,
    );
    if (!check.ok) return refused();

    const found = await inTenant(access.member, async (tx) => {
      const invoice = await getIncoming(tx, incomingId);
      if (!invoice) return null;
      if (kind === 'xml') return { key: invoice.xmlStorageKey, extension: 'xml' };
      if (kind === 'original') {
        return {
          key: invoice.file.storageKey,
          extension: invoice.file.mime === INTAKE_MIME.pdf ? 'pdf' : 'xml',
        };
      }
      const key = (await latestIncomingValidation(tx, incomingId))?.reportStorageKey;
      return key ? { key, extension: 'xml' } : null;
    });
    if (!found) return notFound();

    let stream: ReadStream;
    try {
      stream = intakeStorage().getStream(found.key);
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
    await inTenant(access.member, (tx) => recordIncomingDownload(tx, incomingId, kind));
    const name = `eingang-${incomingId.slice(0, 8)}-${kind}.${found.extension}`;
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      headers: {
        'Content-Type': found.extension === 'pdf' ? 'application/pdf' : 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': `attachment; filename="${name}"`,
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    });
  },
);
