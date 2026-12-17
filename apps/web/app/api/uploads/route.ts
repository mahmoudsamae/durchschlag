import { INTAKE_LIMITS } from '@durchschlag/core';

import { uploadsEnabled } from '../../../lib/intake/config';
import { crossSite, intakeDeps, json, notFound } from '../../../lib/intake/server';
import { acceptUpload } from '../../../lib/intake/service';

// POST /api/uploads: the raw file as the request body, its name URI-encoded in X-File-Name (display only).
// 202 { documentId, jobId, duplicate } | 413/422 { error: <code> } | 404 while the feature flag is off.

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  if (!uploadsEnabled(process.env)) return notFound();
  if (crossSite(request)) return json({ error: 'cross_site' }, 403);
  const declared = Number(request.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > INTAKE_LIMITS.maxUploadBytes) {
    return json({ error: 'file_too_large' }, 413);
  }
  try {
    const result = await acceptUpload(
      intakeDeps(),
      request.body,
      request.headers.get('x-file-name'),
    );
    if (!result.ok)
      return json({ error: result.code }, result.code === 'file_too_large' ? 413 : 422);
    return json(
      { documentId: result.documentId, jobId: result.jobId, duplicate: result.duplicate },
      202,
    );
  } catch {
    // No details: messages can quote file content or infrastructure.
    return json({ error: 'internal' }, 500);
  }
}
