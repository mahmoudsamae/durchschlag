import { authorize } from '../../../../lib/auth/context';
import { limitUpload, uploadStatus } from '../../../../lib/demo/upload-limit';
import { uploadsEnabled, uploadsRequested } from '../../../../lib/intake/config';
import { crossSite, json, notFound } from '../../../../lib/intake/server';
import { acceptUpload } from '../../../../lib/intake/service';
import { memberDeps } from '../../../../lib/invoices/deps';
import { noteFailure, withRequest } from '../../../../lib/observability/request';

// POST /api/invoices/uploads: an upload into the session's company (ADR-0013, ADR-0017): the raw file as the body, its
// name URI-encoded in X-File-Name (display only).
// 202 { documentId, jobId, duplicate } | 401 | 403 | 413/422/429 { error: <code> } | 404 while the feature flag is off.

export const dynamic = 'force-dynamic';

export const POST = withRequest(
  '/api/invoices/uploads',
  async (request: Request): Promise<Response> => {
    if (!uploadsRequested(process.env)) return notFound();
    if (crossSite(request)) return json({ error: 'cross_site' }, 403);
    const access = await authorize('upload.create');
    if (!access.ok) {
      return json({ error: access.reason }, access.reason === 'unauthenticated' ? 401 : 403);
    }
    if (!uploadsEnabled(process.env, access.member.kind)) return notFound();
    try {
      const result = await limitUpload(
        access.member,
        request.headers.get('content-length'),
        (maxBytes) =>
          acceptUpload(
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
          jobId: result.jobId,
          duplicate: result.duplicate,
          ...(result.uploadedAt ? { uploadedAt: result.uploadedAt } : {}),
          ...(result.invoiceId ? { invoiceId: result.invoiceId } : {}),
        },
        202,
      );
    } catch (error) {
      noteFailure(error);
      return json({ error: 'internal' }, 500);
    }
  },
);
