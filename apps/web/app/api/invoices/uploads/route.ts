import { INTAKE_LIMITS } from '@durchschlag/core';

import { authorize } from '../../../../lib/auth/context';
import { uploadsEnabled, uploadsRequested } from '../../../../lib/intake/config';
import { crossSite, json, notFound } from '../../../../lib/intake/server';
import { acceptUpload } from '../../../../lib/intake/service';
import { memberDeps } from '../../../../lib/invoices/deps';

// POST /api/invoices/uploads: an upload into the session's company (ADR-0013, ADR-0017): the raw file as the body, its
// name URI-encoded in X-File-Name (display only).
// 202 { documentId, jobId, duplicate } | 401 | 403 | 413/422 { error: <code> } | 404 while the feature flag is off.

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  if (!uploadsRequested(process.env)) return notFound();
  if (crossSite(request)) return json({ error: 'cross_site' }, 403);
  const access = await authorize('upload.create');
  if (!access.ok) {
    return json({ error: access.reason }, access.reason === 'unauthenticated' ? 401 : 403);
  }
  if (!uploadsEnabled(process.env, access.member.kind)) return notFound();
  const declared = Number(request.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > INTAKE_LIMITS.maxUploadBytes) {
    return json({ error: 'file_too_large' }, 413);
  }
  try {
    const result = await acceptUpload(
      memberDeps(access.member),
      request.body,
      request.headers.get('x-file-name'),
    );
    if (!result.ok)
      return json({ error: result.code }, result.code === 'file_too_large' ? 413 : 422);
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
  } catch {
    return json({ error: 'internal' }, 500);
  }
}
