import { INTAKE_LIMITS } from '@durchschlag/core';

import { authorize } from '../../../../lib/auth/context';
import { acceptIncoming } from '../../../../lib/incoming/upload';
import { uploadsEnabled, uploadsRequested } from '../../../../lib/intake/config';
import { crossSite, json, notFound } from '../../../../lib/intake/server';
import { memberDeps } from '../../../../lib/invoices/deps';

// POST /api/incoming/uploads: a received e-invoice (XML or ZUGFeRD PDF) into the signed-in member's company
// (ADR-0021). The raw file as the body, its name URI-encoded in X-File-Name (display only).
// 202 { documentId, duplicate, receivedAt?, incomingId? } | 401 | 403 | 413/422 { error: <code> } | 404 while uploads
// are switched off.

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  if (!uploadsRequested(process.env)) return notFound();
  if (crossSite(request)) return json({ error: 'cross_site' }, 403);
  const access = await authorize('incoming.write');
  if (!access.ok) {
    return json({ error: access.reason }, access.reason === 'unauthenticated' ? 401 : 403);
  }
  if (!uploadsEnabled(process.env, access.member.kind)) return notFound();
  const declared = Number(request.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > INTAKE_LIMITS.maxUploadBytes) {
    return json({ error: 'file_too_large' }, 413);
  }
  try {
    const result = await acceptIncoming(
      memberDeps(access.member),
      request.body,
      request.headers.get('x-file-name'),
    );
    if (!result.ok)
      return json({ error: result.code }, result.code === 'file_too_large' ? 413 : 422);
    return json(
      {
        documentId: result.documentId,
        duplicate: result.duplicate,
        ...(result.receivedAt ? { receivedAt: result.receivedAt } : {}),
        ...(result.incomingId ? { incomingId: result.incomingId } : {}),
      },
      202,
    );
  } catch {
    return json({ error: 'internal' }, 500);
  }
}
