import { DEMO_LIMITS, effectivePlan, PLANS, type Plan, type PlanId } from '@durchschlag/core';
import {
  demoSandbox,
  finalizedThisMonth,
  getInvoice,
  getSubscription,
  lockUsage,
  pendingInvites,
  recordBillingEvent,
  seatsUsed,
  type Tx,
} from '@durchschlag/db';

// The limits of a plan, checked on the server at the action itself (ADR-0019), in the transaction of the action and
// under a lock of the company. The plan comes from our database and packages/core, never from the browser or a cookie.
//
// There are three: finalizing an invoice, taking a seat, and the AI budget (apps/worker/src/ai-store.ts). Nothing here
// may ever be called for reading, downloading or exporting an invoice (GoBD): gobd.db.test.ts keeps it that way.

export interface PlanLimit {
  readonly limit: number;
  readonly plan: PlanId;
  /** A bigger plan has more of it. */
  readonly canUpgrade: boolean;
  /** The limit of a demo sandbox, which has no plan to change. */
  readonly demo?: true;
}

export const currentPlan = async (tx: Tx): Promise<Plan> =>
  effectivePlan(await getSubscription(tx), new Date());

/**
 * Null: go ahead. Only an invoice (380) that is about to be finalized counts: a correction is a legal duty and never
 * blocked, and a second click on a finalized invoice still gets its number.
 */
export async function invoiceLimit(tx: Tx, id: string): Promise<PlanLimit | null> {
  await lockUsage(tx);
  const invoice = await getInvoice(tx, id);
  if (invoice?.status !== 'validated' || invoice.documentType !== '380') return null;
  const plan = await currentPlan(tx);
  // A sandbox counts what its visitor finalized, not the prepared invoices (ADR-0006).
  const demo = await demoSandbox(tx);
  if (demo) {
    const limit = DEMO_LIMITS.finalizedInvoices;
    return demo.ownInvoices < limit
      ? null
      : { limit, plan: plan.id, canUpgrade: false, demo: true };
  }
  if ((await finalizedThisMonth(tx)) < plan.invoicesPerMonth) return null;
  await recordBillingEvent(tx, 'limit_invoices', plan.id);
  return {
    limit: plan.invoicesPerMonth,
    plan: plan.id,
    canUpgrade: plan.invoicesPerMonth < PLANS.pro.invoicesPerMonth,
  };
}

/** True: no seat is left for one more person. An open invitation of the same address is replaced, not added. */
export async function inviteLimit(tx: Tx, email: string): Promise<boolean> {
  await lockUsage(tx);
  const plan = await currentPlan(tx);
  if ((await seatsUsed(tx, email)) < plan.seats) return false;
  await recordBillingEvent(tx, 'limit_seats', plan.id);
  return true;
}

/** Sending an open invitation again takes no new seat; an expired one gave its seat back and needs a free one. */
export async function resendLimit(tx: Tx, inviteId: string): Promise<boolean> {
  const invite = (await pendingInvites(tx)).find((i) => i.id === inviteId);
  if (!invite || invite.expiresAt.getTime() > Date.now()) return false;
  return inviteLimit(tx, invite.email);
}
