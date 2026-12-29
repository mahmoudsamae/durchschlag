import { getIncomingFile } from '@durchschlag/db';

import { authorize, inTenant } from '../../../../../lib/auth/context';
import { uploadsRequested } from '../../../../../lib/intake/config';
import { json, notFound } from '../../../../../lib/intake/server';
import { noteFailure, withRequest } from '../../../../../lib/observability/request';

// GET /api/incoming/uploads/<documentId>: what became of a received file, for the polling of the upload screen.
// { outcome: 'pending' | 'recorded' | 'duplicate' | 'refused', code?, incomingId?, receivedAt }

export const dynamic = 'force-dynamic';

export const GET = withRequest(
  '/api/incoming/uploads/[documentId]',
  async (
    _request: Request,
    { params }: { params: Promise<{ documentId: string }> },
  ): Promise<Response> => {
    if (!uploadsRequested(process.env)) return notFound();
    const access = await authorize('incoming.read');
    if (!access.ok) {
      return json({ error: access.reason }, access.reason === 'unauthenticated' ? 401 : 403);
    }
    const { documentId } = await params;
    try {
      const file = await inTenant(access.member, (tx) => getIncomingFile(tx, documentId));
      if (!file) return notFound();
      const outcome = file.stalled ? 'refused' : file.outcome;
      const code = file.stalled ? 'processing_failed' : file.code;
      return json(
        {
          outcome,
          ...(code ? { code } : {}),
          ...(file.incomingId ? { incomingId: file.incomingId } : {}),
          receivedAt: file.receivedAt.toISOString(),
        },
        200,
      );
    } catch (error) {
      noteFailure(error);
      return json({ error: 'internal' }, 500);
    }
  },
);
