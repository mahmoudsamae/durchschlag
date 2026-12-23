import { randomUUID } from 'node:crypto';

import { PLAN_IDS, SUBSCRIPTION_STATUSES, type SubscriptionStatus } from '@durchschlag/core';
import { afterAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { readAuditChain, verifyTenantAudit } from './audit.js';
import { createInvite } from './auth.js';
import {
  applySubscription,
  beginBillingSync,
  finalizedThisMonth,
  getStripeCustomer,
  getSubscription,
  linkStripeCustomer,
  lockUsage,
  receiveStripeEvent,
  recordBillingEvent,
  seatsUsed,
} from './billing.js';
import { createDb, type Tx } from './db.js';
import { finalizeInvoice } from './invoices.js';
import { createWorkerDb, enqueueJob, type JobContext } from './queue.js';
import { insertAs, insertValidated } from './test-support/invoices.js';
import { asRole, seedWorld, sqlState, type World } from './test-support/seed.js';

// Billing against a real PostgreSQL (ADR-0019): who can change a subscription (only the worker, only with the right
// lease), the inbox, the order of answers, the counters behind the limits, the audit events.

const env = inject('db');
const db = createDb(env.appUrl);
const worker = createWorkerDb(env.workerUrl);
afterAll(async () => {
  await Promise.all([db.close(), worker.close()]);
});

let w: World;
let customerA: string;
let customerB: string;
const cus = () => `cus_${randomUUID().replaceAll('-', '')}`;
const evt = () => `evt_${randomUUID().replaceAll('-', '')}`;

const asOwnerA = <T>(fn: (tx: Tx) => Promise<T>) =>
  db.withTenant({ tenantId: w.tenantA, userId: w.ownerA }, fn);
const asOwnerB = <T>(fn: (tx: Tx) => Promise<T>) =>
  db.withTenant({ tenantId: w.tenantB, userId: w.ownerB }, fn);
const receive = (customerId: string, id = evt()) =>
  db.withAnonymous((tx) =>
    receiveStripeEvent(tx, {
      id,
      type: 'customer.subscription.updated',
      customerId,
      created: new Date(),
    }),
  );

beforeEach(async () => {
  await asRole(env.migratorUrl, 'DELETE FROM jobs');
  w = await seedWorld(env.migratorUrl);
  customerA = await asOwnerA((tx) => linkStripeCustomer(tx, cus()));
  customerB = await asOwnerB((tx) => linkStripeCustomer(tx, cus()));
});

/** Queues a sync of the tenant and claims it, as the worker does. */
async function lease(customerId = customerA): Promise<JobContext> {
  expect(await receive(customerId)).toBe('queued');
  const workerId = `w-${randomUUID().slice(0, 8)}`;
  const [job] = await worker.claimJobs(workerId, 1, 60);
  if (!job) throw new Error('nothing to claim');
  expect(job.type).toBe('billing_sync');
  return { ...job, workerId };
}
const state = (over: Partial<Parameters<typeof applySubscription>[1]> = {}) => ({
  customerId: customerA,
  subscriptionId: 'sub_A',
  plan: 'pro' as const,
  status: 'active' as SubscriptionStatus,
  currentPeriodEnd: new Date('2027-01-23T00:00:00Z'),
  cancelAt: null,
  ...over,
});
const begin = (ctx: JobContext) => worker.withJob(ctx, beginBillingSync);

describe('who can change a subscription', () => {
  const CALL = `SELECT app.apply_subscription('cus_A', 'sub_A', 'pro', 'active', NULL, NULL, now())`;

  it('not the web app: the apply function and every write on the billing tables are refused', async () => {
    for (const sql of [
      CALL,
      `INSERT INTO subscriptions (tenant_id, stripe_subscription_id, plan, status, fetched_at)
         VALUES (app.current_tenant_id(), 'sub_A', 'pro', 'active', now())`,
      `UPDATE subscriptions SET plan = 'pro'`,
      `DELETE FROM subscriptions`,
      `UPDATE billing_customers SET stripe_customer_id = 'cus_x'`,
      `INSERT INTO billing_customers (tenant_id, stripe_customer_id) VALUES (app.current_tenant_id(), 'cus_x')`,
      `INSERT INTO stripe_events (event_id, tenant_id, type, stripe_customer_id, created)
         VALUES ('evt_1', app.current_tenant_id(), 'x', 'cus_x', now())`,
      `SELECT * FROM stripe_events`,
      `SELECT app.audit_ai_limit(1, 1, 'pro')`,
    ])
      expect(await sqlState(asOwnerA((tx) => tx.query(sql))), sql).toBe('42501');
    expect(await asOwnerA(getSubscription)).toBeNull();
  });

  it('not the worker without a lease, nor with the lease of another kind of job', async () => {
    expect(await sqlState(asRole(env.workerUrl, CALL))).toBe('42501');
    await asOwnerA((tx) => enqueueJob(tx, { type: 'noop', dedupeKey: 'x' }));
    const [job] = await worker.claimJobs('w-noop', 1, 60);
    if (!job) throw new Error('no job');
    const ctx = { ...job, workerId: 'w-noop' };
    expect(
      await sqlState(
        worker.withJob(ctx, async (tx) =>
          applySubscription(tx, { ...state(), askedAt: (await beginBillingSync(tx)).askedAt }),
        ),
      ),
    ).toBe('42501');
  });

  it('the worker, for the company of its job and that company’s customer only', async () => {
    const ctx = await lease();
    const asked = await begin(ctx);
    expect(asked.customerId).toBe(customerA);
    // B's customer in A's job, and A's job presented for B: refused.
    expect(
      await sqlState(
        worker.withJob(ctx, (tx) =>
          applySubscription(tx, { ...state({ customerId: customerB }), askedAt: asked.askedAt }),
        ),
      ),
    ).toBe('42501');
    expect(
      await sqlState(
        worker.withJob({ ...ctx, tenantId: w.tenantB }, (tx) =>
          applySubscription(tx, { ...state({ customerId: customerB }), askedAt: asked.askedAt }),
        ),
      ),
    ).toBe('42501');
    expect(
      await worker.withJob(ctx, (tx) =>
        applySubscription(tx, { ...state(), ...asked, customerId: customerA }),
      ),
    ).toBe('applied');
    expect(await asOwnerA(getSubscription)).toMatchObject({ plan: 'pro', status: 'active' });
    expect(await asOwnerB(getSubscription)).toBeNull();
  });
});

describe('the order of answers', () => {
  it('an answer to an older question never replaces a newer one', async () => {
    const first = await lease();
    const older = await begin(first);
    const second = await lease();
    const newer = await begin(second);
    const apply = (ctx: JobContext, askedAt: string, status: SubscriptionStatus) =>
      worker.withJob(ctx, (tx) => applySubscription(tx, { ...state({ status }), askedAt }));
    expect(await apply(second, newer.askedAt, 'canceled')).toBe('applied');
    expect(await apply(first, older.askedAt, 'active')).toBe('stale');
    expect((await asOwnerA(getSubscription))?.status).toBe('canceled');
  });

  it('refuses a fetch time in the future (it would block every later answer)', async () => {
    const ctx = await lease();
    expect(
      await sqlState(
        worker.withJob(ctx, (tx) => applySubscription(tx, { ...state(), askedAt: '2999-01-01' })),
      ),
    ).toBe('22023');
  });

  it('the grace period starts once per failure and restarts with a new one', async () => {
    const ctx = await lease();
    const put = async (status: SubscriptionStatus, subscriptionId = 'sub_A') => {
      const { askedAt } = await begin(ctx);
      await worker.withJob(ctx, (tx) =>
        applySubscription(tx, { ...state({ status, subscriptionId }), askedAt }),
      );
      return (await asOwnerA(getSubscription))?.pastDueSince?.getTime();
    };
    const start = await put('past_due');
    expect(start).toBeDefined();
    expect(await put('past_due')).toBe(start);
    expect(await put('active')).toBeUndefined();
    const again = await put('past_due');
    expect(again).toBeGreaterThan(start ?? Infinity);
    expect(await put('past_due', 'sub_B')).toBeGreaterThan(again ?? Infinity);
  });
});

describe('the inbox', () => {
  const jobs = async (tenantId: string) =>
    (
      await asRole<{ n: number }>(
        env.migratorUrl,
        `SELECT count(*)::int AS n FROM jobs WHERE tenant_id = $1 AND type = 'billing_sync'`,
        [tenantId],
      )
    ).rows[0]?.n;

  it('a replayed event is a no-op, also when both arrive at once', async () => {
    const id = evt();
    const results = await Promise.all(Array.from({ length: 6 }, () => receive(customerA, id)));
    expect(results.sort()).toEqual([...Array<string>(5).fill('duplicate'), 'queued']);
    expect(await jobs(w.tenantA)).toBe(1);
    // The same id for another customer changes nothing either.
    expect(await receive(customerB, id)).toBe('duplicate');
    expect(await jobs(w.tenantB)).toBe(0);
  });

  it('an unknown customer is ignored: no row, no job', async () => {
    const id = evt();
    expect(await receive('cus_unknown', id)).toBe('unknown_customer');
    const r = await asRole(env.migratorUrl, 'SELECT 1 FROM stripe_events WHERE event_id = $1', [
      id,
    ]);
    expect(r.rowCount).toBe(0);
  });

  it('a sync without attempts left leaves an audit event', async () => {
    const ctx = await lease();
    expect(await worker.failJob(ctx, 'stripe_down', { retryable: false })).toBe('dead');
    const events = await asOwnerA(readAuditChain);
    expect(events.at(-1)).toMatchObject({ action: 'billing.sync_failed', actorKind: 'system' });
    expect((await asOwnerA(verifyTenantAudit)).ok).toBe(true);
  });
});

describe('the customer link', () => {
  it('is made by an owner, once: the first one stays', async () => {
    expect(await asOwnerA((tx) => linkStripeCustomer(tx, cus()))).toBe(customerA);
    const asMember = db.withTenant({ tenantId: w.tenantA, userId: w.memberA }, (tx) =>
      linkStripeCustomer(tx, cus()),
    );
    expect(await sqlState(asMember)).toBe('42501');
  });

  it('a customer belongs to one company, and only owners see it', async () => {
    const other = await seedWorld(env.migratorUrl);
    const steal = db.withTenant({ tenantId: other.tenantA, userId: other.ownerA }, (tx) =>
      linkStripeCustomer(tx, customerA),
    );
    expect(await sqlState(steal)).toBe('23505');
    const seen = await db.withTenant({ tenantId: w.tenantA, userId: w.memberA }, getStripeCustomer);
    expect(seen).toBeNull();
  });
});

describe('usage', () => {
  it('counts finalized invoices of this month: not corrections, not last month, not another company', async () => {
    const year = 2026;
    const ids = await insertValidated(env.migratorUrl, w.tenantA, 2, year);
    for (const id of ids) await asOwnerA((tx) => finalizeInvoice(tx, id));
    expect(await asOwnerA(finalizedThisMonth)).toBe(2);
    expect(await asOwnerB(finalizedThisMonth)).toBe(0);
    await asRole(
      env.migratorUrl,
      `SELECT app.audit_append($1, 'invoice.finalized', 'invoice', gen_random_uuid(), '{"number":"RK-1","type":"381"}')`,
      [w.tenantA],
    );
    expect(await asOwnerA(finalizedThisMonth)).toBe(2);
    // The month starts at midnight in Germany: the last millisecond before does not count, the first one does.
    const insertAt = (seq: number, offsetMs: number) =>
      asRole(
        env.migratorUrl,
        `INSERT INTO audit_log (tenant_id, seq, at_ms, actor_kind, action, target_type, payload, prev_hash, hash)
         VALUES ($1, $2, (extract(epoch FROM date_trunc('month', now() AT TIME ZONE 'Europe/Berlin')
                   AT TIME ZONE 'Europe/Berlin') * 1000)::bigint + $3, 'system', 'invoice.finalized', 'invoice',
                 '{"type":"380"}', repeat('0', 64), repeat('0', 64))`,
        [w.tenantB, seq, offsetMs],
      );
    await insertAt(9001, -1);
    expect(await asOwnerB(finalizedThisMonth)).toBe(0);
    await insertAt(9002, 0);
    expect(await asOwnerB(finalizedThisMonth)).toBe(1);
  });

  it('counts seats: members of every role and open invitations, not expired ones', async () => {
    // Owner, member, advisor, and the advisor whose access ran out (extending it is no way around the limit).
    expect(await asOwnerA((tx) => seatsUsed(tx))).toBe(4);
    await asOwnerA((tx) =>
      createInvite(tx, { email: 'neu@example.test', role: 'member', advisorExpiresAt: null }),
    );
    expect(await asOwnerA((tx) => seatsUsed(tx))).toBe(5);
    expect(await asOwnerA((tx) => seatsUsed(tx, 'NEU@example.test'))).toBe(4);
    // A member sees the number, not the invitation.
    const asMember = { tenantId: w.tenantA, userId: w.memberA };
    expect(await db.withTenant(asMember, (tx) => seatsUsed(tx))).toBe(5);
    await asRole(
      env.migratorUrl,
      `UPDATE invites SET expires_at = now() - interval '1 minute' WHERE tenant_id = $1`,
      [w.tenantA],
    );
    expect(await asOwnerA((tx) => seatsUsed(tx))).toBe(4);
    // Somebody who is no member learns nothing.
    const stranger = { tenantId: w.tenantA, userId: w.stranger };
    expect(await db.withTenant(stranger, (tx) => seatsUsed(tx))).toBe(0);
  });

  it('the usage lock makes two transactions of one company take turns', async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked: () => void = () => undefined;
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const first = asOwnerA(async (tx) => {
      await lockUsage(tx);
      locked();
      await held;
      order.push('first');
    });
    await isLocked;
    const second = asOwnerA(async (tx) => {
      await lockUsage(tx);
      order.push('second');
    });
    await asOwnerB(lockUsage); // another company does not wait
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(['first', 'second']);
  });
});

describe('audit', () => {
  it('logs plan changes once per change, checkout, portal and limits, and the chain holds', async () => {
    const ctx = await lease();
    const put = async (over: Partial<Parameters<typeof applySubscription>[1]>) => {
      const { askedAt } = await begin(ctx);
      await worker.withJob(ctx, (tx) => applySubscription(tx, { ...state(over), askedAt }));
    };
    await put({});
    await put({}); // nothing changed: nothing logged
    await put({ cancelAt: new Date('2027-01-23T12:00:00Z') });
    await asOwnerA((tx) => recordBillingEvent(tx, 'checkout_started', 'free'));
    await asOwnerA((tx) => recordBillingEvent(tx, 'limit_seats', 'free'));
    const events = (await asOwnerA(readAuditChain)).filter((e) => e.action.startsWith('billing.'));
    expect(events.map((e) => [e.action, e.actorKind, e.payload])).toEqual([
      [
        'billing.plan_changed',
        'worker',
        { plan: 'pro', status: 'active', from: 'none', endsOn: '' },
      ],
      [
        'billing.plan_changed',
        'worker',
        { plan: 'pro', status: 'active', from: 'active', endsOn: '2027-01-23' },
      ],
      ['billing.checkout_started', 'user', { plan: 'free' }],
      ['billing.limit_hit', 'user', { limit: 'seats', plan: 'free' }],
    ]);
    expect((await asOwnerA(verifyTenantAudit)).ok).toBe(true);
  });

  it('a member logs a limit but no checkout; an advisor logs nothing', async () => {
    const as = (userId: string, event: 'checkout_started' | 'limit_invoices') =>
      sqlState(
        db.withTenant({ tenantId: w.tenantA, userId }, (tx) =>
          recordBillingEvent(tx, event, 'free'),
        ),
      );
    expect(await as(w.memberA, 'limit_invoices')).toBe('no error');
    expect(await as(w.memberA, 'checkout_started')).toBe('42501');
    expect(await as(w.advisorA, 'limit_invoices')).toBe('42501');
  });
});

it('the constraints list exactly the plans and statuses of packages/core', async () => {
  const r = await asRole<{ def: string }>(
    env.migratorUrl,
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'subscriptions'::regclass AND contype = 'c'`,
  );
  const values = (column: string) =>
    [
      ...(r.rows.find((row) => row.def.startsWith(`CHECK ((${column} = ANY`))?.def ?? '').matchAll(
        /'([a-z_]+)'::text/g,
      ),
    ]
      .map((m) => m[1])
      .sort();
  expect(values('plan')).toEqual([...PLAN_IDS].sort());
  expect(values('status')).toEqual([...SUBSCRIPTION_STATUSES].sort());
});

it('finalized invoices exist without any billing row: nothing in this schema blocks reading them', async () => {
  const id = await insertAs(env.migratorUrl, w.tenantA, { status: 'validated' });
  await asOwnerA((tx) => finalizeInvoice(tx, id));
  const advisor = { tenantId: w.tenantA, userId: w.advisorA };
  const r = await db.withTenant(advisor, (tx) =>
    tx.query('SELECT 1 FROM invoices WHERE id = $1 AND status = $2', [id, 'finalized']),
  );
  expect(r.rowCount).toBe(1);
});
