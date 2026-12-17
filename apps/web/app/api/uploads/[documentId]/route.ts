import { getIntakeStatus } from '@durchschlag/db';

import { uploadsEnabled } from '../../../../lib/intake/config';
import { intakeDeps, json, notFound } from '../../../../lib/intake/server';
import { intakeView } from '../../../../lib/intake/service';

// GET /api/uploads/<documentId>: the intake stage for the polling of the upload screen.

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ documentId: string }> },
): Promise<Response> {
  if (!uploadsEnabled(process.env)) return notFound();
  const { documentId } = await params;
  if (!UUID.test(documentId)) return notFound();
  try {
    const status = await intakeDeps().withTenant((tx) => getIntakeStatus(tx, documentId));
    if (!status) return notFound();
    return json(intakeView(status), 200);
  } catch {
    return json({ error: 'internal' }, 500);
  }
}
