'use server';

import { can } from '@durchschlag/core';
import { finishTour, sharedDb, tourExamples } from '@durchschlag/db';

import { authorize, currentCaller, inTenant } from '../../../lib/auth/context';
import type { TourPages } from './steps';

/** Where the tour goes in the company of the session. Only pages the role may open. */
export async function tourPagesAction(): Promise<TourPages> {
  const none = { start: '/', review: null, invoice: null, incoming: null };
  const access = await authorize('invoice.read');
  if (!access.ok) return none;
  const { member } = access;
  const found = await inTenant(member, tourExamples);
  return {
    start: '/',
    review:
      found.reviewId !== null && can(member.role, 'invoice.write')
        ? `/invoices/${found.reviewId}/review`
        : null,
    invoice: found.finalizedId !== null ? `/invoices/${found.finalizedId}` : null,
    incoming:
      found.incomingId !== null && can(member.role, 'incoming.read')
        ? `/incoming/${found.incomingId}`
        : null,
  };
}

/** The tour was finished or closed: it does not start by itself again for this user, on any device. */
export async function finishTourAction(): Promise<void> {
  const caller = await currentCaller();
  if (caller === null) return;
  await sharedDb().withUser(caller.userId, finishTour);
}
