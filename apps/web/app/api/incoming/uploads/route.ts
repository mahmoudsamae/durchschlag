import { authorize } from '../../../../lib/auth/context';
import { acceptIncoming } from '../../../../lib/incoming/upload';
import { limitUpload, uploadStatus } from '../../../../lib/demo/upload-limit';
import { uploadsEnabled, uploadsRequested } from '../../../../lib/intake/config';
import { crossSite, json, notFound } from '../../../../lib/intake/server';
import { memberDeps } from '../../../../lib/invoices/deps';
import { noteFailure, withRequest } from '../../../../lib/observability/request';

// POST /api/incoming/uploads: a received e-invoice (XML or ZUGFeRD PDF) into the signed-in member's company
// (ADR-0021). The raw file as the body, its name URI-encoded in X-File-Name (display only).
// 202 { documentId, duplicate, receivedAt?, incomingId? } | 401 | 403 | 413/422/429 { error: <code> } | 404 while uploads
// are switched off.

export const dynamic = 'force-dynamic';

export const POST = withRequest(
  '/api/incoming/uploads',
  async (request: Request): Promise<Response> => {
    if (!uploadsRequested(process.env)) return notFound();
    if (crossSite(request)) return json({ error: 'cross_site' }, 403);
    const access = await authorize('incoming.write');
    if (!access.ok) {
      return json({ error: access.reason }, access.reason === 'unauthenticated' ? 401 : 403);
    }
    if (!uploadsEnabled(process.env, access.member.kind)) return notFound();
    try {
      const result = await limitUpload(
        access.member,
        request.headers.get('content-length'),
        (maxBytes) =>
          acceptIncoming(
            memberDeps(access.member),
            request.body,
            request.headers.get('x-file-name'),
            maxBytes,
          ),
      );
      if (!result.ok) return json({ error: result.code }, uploadStatus(result.code));
      return json(
        {
          documentId: result.documentId,
          duplicate: result.duplicate,
          ...(result.receivedAt ? { receivedAt: result.receivedAt } : {}),
          ...(result.incomingId ? { incomingId: result.incomingId } : {}),
        },
        202,
      );
    } catch (error) {
      noteFailure(error);
      return json({ error: 'internal' }, 500);
    }
  },
);
