import type { Action } from '@durchschlag/core';
import { redirect } from 'next/navigation';

import { authorize, requireFresh, type Member } from './context';

// What every server action of a signed-in area starts with. The check is repeated in each action on purpose: a
// layout or page that checked before does not protect an action, which anyone can call with a crafted POST.

/** Where the notice codes go: the page shows a plain sentence for each (and ignores any other value). */
export const NOTICES = [
  'invited',
  'invite-resent',
  'invite-withdrawn',
  'role-changed',
  'removed',
  'left',
  'saved',
  'step-up',
  'demo',
  'forbidden',
  'not-found',
  'invalid',
  'already-member',
  'too-many-invites',
  'last-owner',
  // plans and billing (ADR-0019)
  'seat-limit',
  'billing-off',
  'billing-setup',
  'billing-failed',
  'already-subscribed',
  'no-customer',
  'checkout-done',
  'checkout-cancelled',
] as const;
export type Notice = (typeof NOTICES)[number];

export const parseNotice = (value: unknown): Notice | null =>
  typeof value === 'string' && (NOTICES as readonly string[]).includes(value)
    ? (value as Notice)
    : null;

/** The member of the session's company who may do `action`; anybody else is sent away, nothing happens. */
export async function memberOrRedirect(action: Action, back: string): Promise<Member> {
  const result = await authorize(action);
  if (result.ok) return result.member;
  if (result.reason === 'unauthenticated') redirect('/login');
  if (result.reason === 'no-tenant') redirect('/onboarding');
  redirect(`${back}?notice=forbidden`);
}

/** Risky actions: a recent sign-in, or a fresh link is sent and the action does not run (see requireFresh). */
export async function freshOrRedirect(member: Member, back: string): Promise<void> {
  const step = await requireFresh(member, back);
  if (!step.ok) redirect(`${back}?notice=${step.reason}`);
}
