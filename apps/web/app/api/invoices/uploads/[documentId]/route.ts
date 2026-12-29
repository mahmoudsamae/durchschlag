import { getIntakeStatus } from '@durchschlag/db';

import { authorize, inTenant } from '../../../../../lib/auth/context';
import { uploadsRequested } from '../../../../../lib/intake/config';
import { json, notFound } from '../../../../../lib/intake/server';
import { intakeView } from '../../../../../lib/intake/service';
import { noteFailure, withRequest } from '../../../../../lib/observability/request';

// GET /api/invoices/uploads/<documentId>: the intake stage for the polling of the upload screen, for a document of the
// signed-in member's company.

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const GET = withRequest(
  '/api/invoices/uploads/[documentId]',
  async (
    _request: Request,
    { params }: { params: Promise<{ documentId: string }> },
  ): Promise<Response> => {
    if (!uploadsRequested(process.env)) return notFound();
    const access = await authorize('invoice.read');
    if (!access.ok) {
      return json({ error: access.reason }, access.reason === 'unauthenticated' ? 401 : 403);
    }
    const { documentId } = await params;
    if (!UUID.test(documentId)) return notFound();
    try {
      const status = await inTenant(access.member, (tx) => getIntakeStatus(tx, documentId));
      if (!status) return notFound();
      return json(intakeView(status), 200);
    } catch (error) {
      noteFailure(error);
      return json({ error: 'internal' }, 500);
    }
  },
);
