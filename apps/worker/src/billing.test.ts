import { randomUUID } from 'node:crypto';

import type { RemoteSubscription } from '@durchschlag/billing';
import { createFakeStripe, fakeSubscription, type FakeStripe } from '@durchschlag/billing/testing';
import { effectivePlan } from '@durchschlag/core';
import {
  createDb,
  createWorkerDb,
  getSubscription,
  linkStripeCustomer,
  readAuditChain,
  receiveStripeEvent,
} from '@durchschlag/db';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createBillingSyncHandler } from './billing.js';
import { readConfig } from './config.js';
import { createRunner, type Runner } from './runner.js';
import { clearQueue, env, seedTenant, sql, waitFor, type Seeded } from './test-support.js';

// The second half of the webhook (ADR-0019), against a real PostgreSQL and a Stripe in memory: every event leads to a
// re-fetch, so neither the payload nor the order of events decides anything.

const app = createDb(env.appUrl);
const workerDb = createWorkerDb(env.workerUrl, { max: 6 });
const runners: Runner[] = [];
let stripe: FakeStripe;
let a: Seeded & { customer: string };
let b: Seeded & { customer: string };

async function company(name: string) {
  const t = await seedTenant(name);
  const customer = await stripe.createCustomer({ tenantId: t.tenantId, email: 'x@example.test' });
  await app.withTenant(t, (tx) => linkStripeCustomer(tx, customer));
  return { ...t, customer };
}

beforeEach(async () => {
  await clearQueue();
  stripe = createFakeStripe();
  a = await company('Firma A GmbH');
  b = await company('Firma B GmbH');
});
afterEach(() => Promise.all(runners.splice(0).map((r) => r.stop())));
afterAll(() => Promise.all([app.close(), workerDb.close()]));

function start(reader: FakeStripe | undefined = stripe): void {
  const runner = createRunner({
    db: workerDb,
    handlers: { billing_sync: createBillingSyncHandler(reader) },
    log: () => undefined,
    workerId: `w-${randomUUID().slice(0, 8)}`,
    concurrency: 2,
    pollMs: 20,
    leaseSeconds: 30,
    shutdownMs: 2000,
    retryBaseSeconds: 0,
  });
  runners.push(runner);
  runner.start();
}
const event = (customerId: string, type = 'customer.subscription.updated') =>
  app.withAnonymous((tx) =>
    receiveStripeEvent(tx, {
      id: `evt_${randomUUID().replaceAll('-', '')}`,
      type,
      customerId,
      created: new Date(),
    }),
  );
const settled = () =>
  waitFor(
    async () => {
      const r = await sql<{ status: string; last_error: string | null; attempts: number }>(
        env.migratorUrl,
        `SELECT status, last_error, attempts FROM jobs WHERE type = 'billing_sync'`,
      );
      return r.rows.every((j) => j.status === 'done' || j.status === 'dead') ? r.rows : undefined;
    },
    15_000,
    'billing jobs settled',
  );
const planOf = async (t: Seeded) =>
  effectivePlan(await app.withTenant(t, getSubscription), new Date()).id;
const has = (t: Seeded & { customer: string }, ...subscriptions: RemoteSubscription[]) =>
  stripe.customers.set(t.customer, { tenantId: t.tenantId, deleted: false, subscriptions });

describe('billing_sync', () => {
  it('applies what Stripe says now, whatever the event was called', async () => {
    has(a, fakeSubscription({ tenantId: a.tenantId }));
    // The event claims an end; Stripe says the subscription is active.
    await event(a.customer, 'customer.subscription.deleted');
    start();
    expect(await settled()).toMatchObject([{ status: 'done' }]);
    expect(await planOf(a)).toBe('pro');
  });

  it('events in reverse order end in the right state', async () => {
    has(a, fakeSubscription({ tenantId: a.tenantId, status: 'canceled' }));
    for (const type of [
      'customer.subscription.deleted',
      'customer.subscription.updated',
      'customer.subscription.created',
      'checkout.session.completed',
    ])
      await event(a.customer, type);
    start();
    expect(await settled()).toHaveLength(4);
    expect(await app.withTenant(a, getSubscription)).toMatchObject({ status: 'canceled' });
    expect(await planOf(a)).toBe('free');
  });

  it('a late event of an old, ended subscription does not hide the new one', async () => {
    has(
      a,
      fakeSubscription({ tenantId: a.tenantId, status: 'canceled', created: new Date(2026, 0, 1) }),
      fakeSubscription({ tenantId: a.tenantId }),
    );
    await event(a.customer, 'customer.subscription.deleted');
    start();
    await settled();
    expect(await planOf(a)).toBe('pro');
  });

  it('an event for company A never changes company B', async () => {
    has(a, fakeSubscription({ tenantId: a.tenantId }));
    has(b, fakeSubscription({ tenantId: b.tenantId }));
    await event(a.customer);
    start();
    await settled();
    expect(await planOf(a)).toBe('pro');
    expect(await app.withTenant(b, getSubscription)).toBeNull();
  });

  it('a customer or a subscription that names another company changes nothing', async () => {
    stripe.customers.set(a.customer, {
      tenantId: b.tenantId,
      deleted: false,
      subscriptions: [fakeSubscription({ tenantId: a.tenantId })],
    });
    has(b, fakeSubscription({ tenantId: a.tenantId }));
    await event(a.customer);
    await event(b.customer);
    start();
    const jobs = await settled();
    expect(jobs.map((j) => j.last_error).filter(Boolean)).toEqual(['tenant_mismatch']);
    for (const t of [a, b]) expect(await app.withTenant(t, getSubscription)).toBeNull();
  });

  it('an unknown price buys nothing', async () => {
    has(a, fakeSubscription({ tenantId: a.tenantId, lookupKey: 'something_else' }));
    await event(a.customer);
    start();
    await settled();
    expect(await planOf(a)).toBe('free');
  });

  it('a customer deleted at Stripe ends the plan', async () => {
    has(a, fakeSubscription({ tenantId: a.tenantId }));
    await event(a.customer);
    start();
    await settled();
    stripe.customers.set(a.customer, { tenantId: null, deleted: true, subscriptions: [] });
    await event(a.customer);
    await settled();
    expect(await app.withTenant(a, getSubscription)).toMatchObject({ status: 'canceled' });
  });

  it('is tried again while Stripe is away, and succeeds when it is back', async () => {
    has(a, fakeSubscription({ tenantId: a.tenantId }));
    stripe.failWith = new Error('503');
    await event(a.customer);
    start();
    await waitFor(() => Promise.resolve(stripe.calls.length >= 3), 10_000, 'a retry');
    stripe.failWith = null;
    expect(await settled()).toMatchObject([{ status: 'done' }]);
    expect(await planOf(a)).toBe('pro');
  });

  it('gives up after eight attempts, keeps the stored state and leaves an audit event', async () => {
    stripe.failWith = new Error('503');
    await event(a.customer);
    start();
    expect(await settled()).toMatchObject([{ status: 'dead', attempts: 8, last_error: 'Error' }]);
    const chain = await app.withTenant(a, readAuditChain);
    expect(chain.at(-1)).toMatchObject({
      action: 'billing.sync_failed',
      payload: { attempts: '8' },
    });
    expect(await app.withTenant(a, getSubscription)).toBeNull();
  });

  it('a customer this account does not know (another key?) changes nothing', async () => {
    has(a, fakeSubscription({ tenantId: a.tenantId }));
    await event(a.customer);
    start();
    await settled();
    stripe.customers.delete(a.customer);
    await event(a.customer);
    expect((await settled()).map((j) => j.last_error)).toContain('stripe_customer_unknown');
    expect(await planOf(a)).toBe('pro');
  });
});

describe('the key of the worker', () => {
  const base = { WORKER_DATABASE_URL: 'postgresql://x:y@localhost/db' };

  it.each(['STRIPE_SECRET_KEY', 'STRIPE_WORKER_KEY'])('a live %s stops the start', (name) => {
    const live = ['rk', 'live', 'FAKE0000'].join('_');
    let message = '';
    try {
      readConfig({ ...base, [name]: live });
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain(`${name} must be a Stripe TEST key`);
    expect(message).not.toContain(live);
  });

  it('prefers its own restricted key and never prints it', () => {
    const config = readConfig({
      ...base,
      STRIPE_SECRET_KEY: 'rk_test_web',
      STRIPE_WORKER_KEY: 'rk_test_worker',
    });
    expect(config.stripeKey).toBe('rk_test_worker');
    expect(JSON.stringify(config)).not.toContain('rk_test');
  });
});
