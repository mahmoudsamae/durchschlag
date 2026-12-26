'use server';

import type { Action } from '@durchschlag/core';
import {
  getIncoming,
  recheckIncoming,
  recordIncomingViewed,
  setIncomingStatus,
} from '@durchschlag/db';
import { revalidatePath } from 'next/cache';

import { authorize, inTenant, type Member } from '../../lib/auth/context';
import { INCOMING_FILE_KINDS, incomingFileUrl } from '../../lib/incoming/urls';

// Server actions of a received invoice (ADR-0021). The member comes from the session, the role is checked with the
// matrix of packages/core, and the id must belong to that company: row level security shows nothing else.

export type IncomingActionResult = {
  readonly status: 'ok' | 'forbidden' | 'not_found' | 'conflict';
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function member(id: unknown, action: Action): Promise<Member | IncomingActionResult> {
  const result = await authorize(action);
  if (!result.ok) return { status: 'forbidden' };
  return typeof id === 'string' && UUID.test(id) ? result.member : { status: 'not_found' };
}
const denied = (m: Member | IncomingActionResult): m is IncomingActionResult => 'status' in m;

/** Called once the page is open in a browser, so that prefetching a link does not count as viewing. */
export async function viewedIncomingAction(id: string): Promise<IncomingActionResult> {
  const m = await member(id, 'incoming.read');
  if (denied(m)) return m;
  return inTenant(m, async (tx) => {
    if (!(await getIncoming(tx, id))) return { status: 'not_found' as const };
    await recordIncomingViewed(tx, id);
    return { status: 'ok' as const };
  });
}

export async function incomingStatusAction(
  id: string,
  move: unknown,
  bankConfirmed: unknown,
): Promise<IncomingActionResult> {
  const m = await member(id, 'incoming.write');
  if (denied(m)) return m;
  if (move !== 'check' && move !== 'pay' && move !== 'revert_payment')
    return { status: 'conflict' };
  const result = await inTenant(m, async (tx) => {
    if (!(await getIncoming(tx, id))) return { status: 'not_found' as const };
    const moved = await setIncomingStatus(tx, id, move, {
      // A confirmation of bank details is only ever part of checking the invoice.
      bankConfirmed: move === 'check' && bankConfirmed === true,
    });
    return { status: moved ? ('ok' as const) : ('conflict' as const) };
  });
  revalidatePath(`/incoming/${id}`);
  return result;
}

export async function recheckIncomingAction(id: string): Promise<IncomingActionResult> {
  const m = await member(id, 'incoming.write');
  if (denied(m)) return m;
  const queued = await inTenant(m, (tx) => recheckIncoming(tx, id));
  revalidatePath(`/incoming/${id}`);
  return { status: queued ? 'ok' : 'not_found' };
}

export async function incomingDownloadUrlAction(
  id: string,
  kind: unknown,
): Promise<IncomingActionResult & { readonly url?: string }> {
  const m = await member(id, 'incoming.export');
  if (denied(m)) return m;
  const wanted = INCOMING_FILE_KINDS.find((k) => k === kind);
  const found = await inTenant(m, (tx) => getIncoming(tx, id));
  return wanted && found
    ? { status: 'ok', url: incomingFileUrl(m.tenantId, id, wanted) }
    : { status: 'not_found' };
}
