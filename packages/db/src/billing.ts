import { type PlanId, type SubscriptionState, type SubscriptionStatus } from '@durchschlag/core';

import { UUID, type Tx } from './db.js';

// Plans, usage and the Stripe inbox (ADR-0019, migration 0017). The web app reads the state, links a customer and
// receives verified events; only the worker, holding the lease of a `billing_sync` job, can change a subscription.

export interface SubscriptionRecord extends SubscriptionState {
  readonly subscriptionId: string;
  readonly currentPeriodEnd: Date | null;
  readonly cancelAt: Date | null;
  readonly fetchedAt: Date;
}

/** The subscription of the current tenant, or null: never subscribed. App role and worker (while it holds a job). */
export async function getSubscription(tx: Tx): Promise<SubscriptionRecord | null> {
  const r = await tx.query<{
    id: string;
    plan: PlanId;
    status: SubscriptionStatus;
    past_due_since: Date | null;
    current_period_end: Date | null;
    cancel_at: Date | null;
    fetched_at: Date;
  }>(
    `SELECT stripe_subscription_id AS id, plan, status, past_due_since, current_period_end, cancel_at, fetched_at FROM subscriptions
      WHERE tenant_id = app.current_tenant_id()`,
  );
  const row = r.rows[0];
  return row
    ? {
        subscriptionId: row.id,
        plan: row.plan,
        status: row.status,
        pastDueSince: row.past_due_since,
        currentPeriodEnd: row.current_period_end,
        cancelAt: row.cancel_at,
        fetchedAt: row.fetched_at,
      }
    : null;
}

// --- usage ----------------------------------------------------------------------------------------------------------

/** Take it before counting for a limit: whoever counts and then acts takes turns, until the transaction ends. */
export async function lockUsage(tx: Tx): Promise<void> {
  await tx.query('SELECT app.lock_usage()');
}

/** Invoices (380, never corrections) finalized in this calendar month in Germany. */
export async function finalizedThisMonth(tx: Tx): Promise<number> {
  const r = await tx.query<{ n: number }>('SELECT app.finalized_this_month() AS n');
  return r.rows[0]?.n ?? 0;
}

/** Members plus open invitations. `exceptEmail`: an open invitation that is about to be sent again does not count. */
export async function seatsUsed(tx: Tx, exceptEmail: string | null = null): Promise<number> {
  const r = await tx.query<{ n: number | null }>('SELECT app.seats_used($1) AS n', [exceptEmail]);
  return r.rows[0]?.n ?? 0;
}

// --- audit ----------------------------------------------------------------------------------------------------------

export type BillingAuditEvent =
  'checkout_started' | 'portal_opened' | 'limit_invoices' | 'limit_seats';

export async function recordBillingEvent(
  tx: Tx,
  event: BillingAuditEvent,
  plan: PlanId,
): Promise<void> {
  await tx.query('SELECT app.audit_billing($1, $2)', [event, plan]);
}

/**
 * Worker, after `reserveAi` refused: true (and logged once per document) when the month budget of the company was the
 * reason, false when it was the daily cap of the whole service.
 */
export async function recordAiLimit(
  tx: Tx,
  input: {
    readonly micros: number;
    readonly tenantMonthCapMicros: number;
    readonly plan: PlanId;
  },
): Promise<boolean> {
  const r = await tx.query<{ hit: boolean }>('SELECT app.audit_ai_limit($1, $2, $3) AS hit', [
    input.micros,
    input.tenantMonthCapMicros,
    input.plan,
  ]);
  return r.rows[0]?.hit === true;
}

/** Did the AI skip this document because the plan's budget was used up? (For the note on the review screen.) */
export async function hitAiLimit(tx: Tx, documentId: string): Promise<boolean> {
  if (!UUID.test(documentId)) throw new TypeError('document id must be a UUID');
  const r = await tx.query(
    `SELECT 1 FROM audit_log WHERE tenant_id = app.current_tenant_id() AND action = 'billing.limit_hit'
        AND payload ->> 'document' = $1`,
    [documentId],
  );
  return r.rows.length > 0;
}

// --- customer and inbox (web app) -----------------------------------------------------------------------------------

/** The Stripe customer of the current tenant, or null. Owners, and the worker while it holds a job. */
export async function getStripeCustomer(tx: Tx): Promise<string | null> {
  const r = await tx.query<{ id: string }>(
    'SELECT stripe_customer_id AS id FROM billing_customers WHERE tenant_id = app.current_tenant_id()',
  );
  return r.rows[0]?.id ?? null;
}

/** Owner only. Returns the customer the company has from now on: this one, or the one that was there first. */
export async function linkStripeCustomer(tx: Tx, customerId: string): Promise<string> {
  const r = await tx.query<{ id: string }>('SELECT app.link_stripe_customer($1) AS id', [
    customerId,
  ]);
  const id = r.rows[0]?.id;
  if (!id) throw new Error('link_stripe_customer returned no customer');
  return id;
}

export type ReceiveResult = 'queued' | 'duplicate' | 'unknown_customer';

/** Stores a VERIFIED webhook event and queues the job that asks Stripe, in one transaction (`withAnonymous`). */
export async function receiveStripeEvent(
  tx: Tx,
  event: {
    readonly id: string;
    readonly type: string;
    readonly customerId: string;
    readonly created: Date;
  },
): Promise<ReceiveResult> {
  const r = await tx.query<{ r: ReceiveResult }>(
    'SELECT app.receive_stripe_event($1, $2, $3, $4) AS r',
    [event.id, event.type, event.customerId, event.created],
  );
  return r.rows[0]?.r ?? 'unknown_customer';
}

// --- worker ---------------------------------------------------------------------------------------------------------

/** What the sync asks Stripe for, and the database time of the question (as text: a Date would cut microseconds). */
export async function beginBillingSync(
  tx: Tx,
): Promise<{ readonly customerId: string | null; readonly askedAt: string }> {
  const customerId = await getStripeCustomer(tx);
  const r = await tx.query<{ at: string }>('SELECT clock_timestamp()::text AS at');
  return { customerId, askedAt: r.rows[0]?.at ?? '' };
}

/** Applies the state fetched from Stripe. Needs the lease of a `billing_sync` job; `stale` = a newer answer is stored. */
export async function applySubscription(
  tx: Tx,
  input: {
    readonly customerId: string;
    readonly subscriptionId: string;
    readonly plan: PlanId;
    readonly status: SubscriptionStatus;
    readonly currentPeriodEnd: Date | null;
    readonly cancelAt: Date | null;
    readonly askedAt: string;
  },
): Promise<'applied' | 'stale'> {
  const r = await tx.query<{ r: 'applied' | 'stale' }>(
    'SELECT app.apply_subscription($1, $2, $3, $4, $5, $6, $7::timestamptz) AS r',
    [
      input.customerId,
      input.subscriptionId,
      input.plan,
      input.status,
      input.currentPeriodEnd,
      input.cancelAt,
      input.askedAt,
    ],
  );
  return r.rows[0]?.r ?? 'stale';
}
