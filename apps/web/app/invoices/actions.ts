'use server';

import { ExportRefusedError, getExport, requestExport, takeDemoSlot } from '@durchschlag/db';

import { authorize, inTenant } from '../../lib/auth/context';
import { exportUrl } from '../../lib/invoices/urls';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export type ExportActionResult =
  | { readonly status: 'ok'; readonly id: string }
  | { readonly status: 'empty' | 'too_large' | 'demo_limit' | 'forbidden' | 'invalid' | 'failed' };

export async function requestExportAction(input: {
  readonly kind: string;
  readonly from?: string;
  readonly to?: string;
  readonly ids?: readonly string[];
}): Promise<ExportActionResult> {
  const access = await authorize('invoice.export');
  if (!access.ok) return { status: 'forbidden' };
  if (input.kind !== 'gobd' && input.kind !== 'csv') return { status: 'invalid' };
  const kind = input.kind;
  const ids = (input.ids ?? []).filter((id) => UUID.test(id)).slice(0, 500);
  const from = input.from && ISO_DATE.test(input.from) ? input.from : undefined;
  const to = input.to && ISO_DATE.test(input.to) ? input.to : undefined;
  if (ids.length === 0 && (!from || !to)) return { status: 'invalid' };
  try {
    // One transaction: an export that is refused gives its place back (only a demo sandbox has a limit, ADR-0006).
    const id = await inTenant(access.member, async (tx) =>
      (await takeDemoSlot(tx, 'export'))
        ? requestExport(tx, {
            kind,
            ...(from ? { from } : {}),
            ...(to ? { to } : {}),
            ...(ids.length > 0 ? { ids } : {}),
          })
        : null,
    );
    return id === null ? { status: 'demo_limit' } : { status: 'ok', id };
  } catch (error) {
    if (error instanceof ExportRefusedError) return { status: error.code };
    return { status: 'failed' };
  }
}

export async function downloadExportAction(
  exportId: string,
): Promise<
  { readonly status: 'ok'; readonly url: string } | { readonly status: 'forbidden' | 'not_found' }
> {
  const access = await authorize('invoice.export');
  if (!access.ok) return { status: 'forbidden' };
  if (!UUID.test(exportId)) return { status: 'not_found' };
  const found = await inTenant(access.member, (tx) => getExport(tx, exportId));
  if (!found || found.status !== 'ready') return { status: 'not_found' };
  return { status: 'ok', url: exportUrl(access.member.tenantId, found.id) };
}
