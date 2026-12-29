import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { BillingGateway } from '@durchschlag/billing';
import {
  createFakeStripe,
  fakeSubscription,
  signedEvent,
  TEST_WEBHOOK_SECRET,
} from '@durchschlag/billing/testing';
import { PLANS } from '@durchschlag/core';
import { createDb, DEMO_MASTER_DATA, hashToken } from '@durchschlag/db';
import { NextIntlClientProvider } from 'next-intl';
import pg from 'pg';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import de from '../../messages/de.json';
import en from '../../messages/en.json';
import { SESSION_COOKIE } from '../auth/config';
import { makePro } from './test-support/plan';

// Billing in the web app (ADR-0019), against a real PostgreSQL and a Stripe in memory: the webhook inbox, Checkout and
// portal, the limits at the action, and the rule that no plan ever blocks reading, downloading or exporting (GoBD).

const hoisted = vi.hoisted(() => {
  class Redirected extends Error {
    constructor(readonly url: string) {
      super(`redirect ${url}`);
    }
  }
  const gateway: { current: BillingGateway | undefined } = { current: undefined };
  return {
    Redirected,
    jar: new Map<string, string>(),
    headers: new Map<string, string>(),
    gateway,
  };
});
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const value = hoisted.jar.get(name);
        return value === undefined ? undefined : { name, value };
      },
      set: (name: string, value: string) => hoisted.jar.set(name, value),
    }),
  headers: () =>
    Promise.resolve({ get: (name: string) => hoisted.headers.get(name.toLowerCase()) ?? null }),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new hoisted.Redirected(url);
  },
  notFound: () => {
    throw new hoisted.Redirected('/404');
  },
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => '/',
}));
vi.mock('next-intl/server', async () => {
  const messages = (await import('../../messages/de.json')).default;
  const { createTranslator } = await import('next-intl');
  return {
    getLocale: () => Promise.resolve('de'),
    getTranslations: (namespace?: string) =>
      Promise.resolve(
        createTranslator({ locale: 'de', messages, ...(namespace ? { namespace } : {}) } as never),
      ),
  };
});
vi.mock('./server', async (original) => ({
  ...(await original<object>()),
  billingGateway: () => hoisted.gateway.current,
}));

declare module 'vitest' {
  export interface ProvidedContext {
    db: { migratorUrl: string; appUrl: string; workerUrl: string };
  }
}

const env = inject('db');
const db = createDb(env.appUrl, { max: 12 });
const files = mkdtempSync(join(tmpdir(), 'durchschlag-billing-'));
let stripe = createFakeStripe();

beforeAll(() => {
  process.env['DATABASE_URL'] = env.appUrl;
  process.env['RATE_LIMIT_SECRET'] = 'k'.repeat(40);
  process.env['FILE_URL_SECRET'] = 'f'.repeat(40);
  process.env['DURCHSCHLAG_STORAGE_DIR'] = files; // never the storage of the development stack
  process.env['STRIPE_WEBHOOK_SECRET'] = TEST_WEBHOOK_SECRET;
  process.env['APP_BASE_URL'] = 'https://durchschlag.test';
});
afterAll(async () => {
  await db.close();
  rmSync(files, { recursive: true, force: true });
});
beforeEach(() => {
  hoisted.jar.clear();
  hoisted.headers.clear();
  stripe = createFakeStripe();
  hoisted.gateway.current = stripe;
});

async function sql<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  values: unknown[] = [],
) {
  const client = new pg.Client({ connectionString: env.migratorUrl });
  await client.connect();
  try {
    return await client.query<T>(text, values);
  } finally {
    await client.end();
  }
}
const count = async (text: string, values: unknown[]) =>
  Number((await sql<{ n: string }>(`SELECT count(*) AS n FROM ${text}`, values)).rows[0]?.n);
async function run<T>(fn: () => Promise<T>): Promise<{ redirect?: string; value?: T }> {
  try {
    return { value: await fn() };
  } catch (error) {
    if (error instanceof hoisted.Redirected) return { redirect: error.url };
    throw error;
  }
}
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};
const render = (element: unknown, messages: typeof de = de) =>
  renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale: messages === de ? 'de' : 'en',
      messages,
      children: element as ReactElement,
    }),
  );

// --- people ---------------------------------------------------------------------------------------------------------

interface Person {
  readonly tenantId: string;
  readonly userId: string;
  readonly email: string;
  readonly secret: string;
}
async function person(tenantId: string, role: 'owner' | 'member' | 'advisor'): Promise<Person> {
  const userId = randomUUID();
  const email = `${role}-${userId.slice(0, 8)}@example.test`;
  const secret = randomBytes(32).toString('base64url');
  await sql('INSERT INTO users (id, email) VALUES ($1, $2)', [userId, email]);
  await sql(
    `INSERT INTO memberships (tenant_id, user_id, role, advisor_expires_at)
     VALUES ($1, $2, $3, CASE WHEN $3 = 'advisor' THEN now() + interval '30 days' END)`,
    [tenantId, userId, role],
  );
  await sql(
    `INSERT INTO sessions (id_hash, user_id, tenant_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 day')`,
    [hashToken(secret), userId, tenantId],
  );
  return { tenantId, userId, email, secret };
}
async function company(): Promise<Person> {
  const tenantId = randomUUID();
  await sql('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, 'Muster GmbH']);
  await sql('INSERT INTO tenant_master_data (tenant_id, master) VALUES ($1, $2)', [
    tenantId,
    JSON.stringify(DEMO_MASTER_DATA),
  ]);
  return person(tenantId, 'owner');
}
const as = (p: Person): void => {
  hoisted.jar.clear();
  hoisted.jar.set(SESSION_COOKIE, p.secret);
};
const events = async (p: Person) =>
  (
    await sql<{ action: string; payload: Record<string, string> }>(
      `SELECT action, payload FROM audit_log WHERE tenant_id = $1 AND action LIKE 'billing.%' ORDER BY seq`,
      [p.tenantId],
    )
  ).rows;

// --- invoices -------------------------------------------------------------------------------------------------------

const DRAFT = JSON.stringify({
  documentType: '380',
  issueDate: '2026-12-01',
  delivery: { date: '2026-11-30' },
  buyer: {
    name: 'Café Beispiel GmbH',
    address: { street: 'Weg 2', postalCode: '93049', city: 'Regensburg', country: 'DE' },
  },
  lines: [
    {
      id: '1',
      name: 'Brot',
      quantity: '1',
      unitCode: 'H87',
      unitPrice: '3.00',
      vat: { category: 'S', rate: '7' },
    },
  ],
});
async function validated(p: Person): Promise<string> {
  const id = randomUUID();
  await sql(
    `INSERT INTO invoices (tenant_id, id, status, document_type, draft, review_round)
     VALUES ($1, $2, 'validated', '380', $3, 1)`,
    [p.tenantId, id, DRAFT],
  );
  await sql(
    `INSERT INTO invoice_validations (tenant_id, invoice_id, round, outcome, master_updated_at)
     SELECT $1, $2, 1, 'passed', updated_at FROM tenant_master_data WHERE tenant_id = $1`,
    [p.tenantId, id],
  );
  return id;
}
/** Lets the audit log say that `n` invoices were finalized this month. */
const useInvoices = (p: Person, n: number) =>
  sql(
    `SELECT app.audit_append($1, 'invoice.finalized', 'invoice', gen_random_uuid(), '{"type":"380"}')
       FROM generate_series(1, $2::int)`,
    [p.tenantId, n],
  );
const finalize = async (id: string) =>
  (await import('../../app/invoices/[id]/actions')).finalizeAction(id);

// --------------------------------------------------------------------------------------------------------------------

describe('the webhook', () => {
  const post = async (body: string, signature: string | null, headers = {}) => {
    const { POST } = await import('../../app/api/stripe/webhook/route');
    return POST(
      new Request('http://localhost/api/stripe/webhook', {
        method: 'POST',
        body,
        headers: { ...headers, ...(signature === null ? {} : { 'stripe-signature': signature }) },
      }),
    );
  };
  async function customer(p: Person): Promise<string> {
    const id = `cus_${randomUUID().replaceAll('-', '')}`;
    await sql('INSERT INTO billing_customers (tenant_id, stripe_customer_id) VALUES ($1, $2)', [
      p.tenantId,
      id,
    ]);
    return id;
  }
  const TYPE = 'customer.subscription.updated';
  const stored = (p: Person) => count('stripe_events WHERE tenant_id = $1', [p.tenantId]);
  const jobs = (p: Person) =>
    count(`jobs WHERE tenant_id = $1 AND type = 'billing_sync'`, [p.tenantId]);

  it('stores a verified event and queues one sync; a replay changes nothing', async () => {
    const p = await company();
    const e = signedEvent({ type: TYPE, customer: await customer(p) });
    const first = await post(e.body, e.signature);
    expect(first.status).toBe(200);
    for (let i = 0; i < 2; i += 1) expect((await post(e.body, e.signature)).status).toBe(200);
    // The job carries the id of the request that brought the event (ADR-0022).
    const job = await sql<{ trace_id: string }>('SELECT trace_id FROM jobs WHERE tenant_id = $1', [
      p.tenantId,
    ]);
    expect(job.rows).toEqual([{ trace_id: first.headers.get('x-request-id') }]);
    expect([await stored(p), await jobs(p)]).toEqual([1, 1]);
    // It never talks to Stripe and changes no plan itself.
    expect(stripe.calls).toEqual([]);
    expect(await count('subscriptions WHERE tenant_id = $1', [p.tenantId])).toBe(0);
  });

  it('refuses what is not proven to come from Stripe’s test mode, and does nothing', async () => {
    const p = await company();
    const c = await customer(p);
    const good = signedEvent({ type: TYPE, customer: c });
    const wrong = signedEvent({ type: TYPE, customer: c }, { secret: 'whsec_someone_else' });
    const old = signedEvent(
      { type: TYPE, customer: c },
      { timestamp: Math.floor(Date.now() / 1000) - 600 },
    );
    const live = signedEvent({ type: TYPE, customer: c, livemode: true });
    const cases: [string, string, string | null][] = [
      ['tampered', good.body.replace(TYPE, 'customer.subscription.deleted'), good.signature],
      ['wrong secret', wrong.body, wrong.signature],
      ['missing header', good.body, null],
      ['old timestamp', old.body, old.signature],
      ['live mode', live.body, live.signature],
    ];
    for (const [name, body, signature] of cases)
      expect((await post(body, signature)).status, name).toBe(400);
    expect([await stored(p), await jobs(p)]).toEqual([0, 0]);
  });

  it('caps the size, with and without a declared length', async () => {
    const big = 'x'.repeat(300 * 1024);
    expect((await post(big, 't=1,v1=00')).status).toBe(413);
    expect((await post('{}', 't=1,v1=00', { 'content-length': '999999999' })).status).toBe(413);
  });

  it('answers 200 to an unknown customer and to other events, and stores nothing', async () => {
    const before = await count('stripe_events', []);
    const p = await company();
    for (const e of [
      signedEvent({ type: TYPE, customer: 'cus_nobody' }),
      signedEvent({ type: 'customer.created', customer: await customer(p) }),
    ])
      expect((await post(e.body, e.signature)).status).toBe(200);
    expect(await count('stripe_events', [])).toBe(before);
  });

  it('an event for company A leaves company B alone, whatever else the payload names', async () => {
    const [a, b] = [await company(), await company()];
    await customer(b);
    const e = signedEvent({
      type: TYPE,
      customer: await customer(a),
      object: { metadata: { tenant_id: b.tenantId }, client_reference_id: b.tenantId },
    });
    expect((await post(e.body, e.signature)).status).toBe(200);
    expect([await jobs(a), await jobs(b), await stored(b)]).toEqual([1, 0, 0]);
  });

  it('does not exist without a signing secret', async () => {
    const e = signedEvent({ type: TYPE, customer: 'cus_x' });
    delete process.env['STRIPE_WEBHOOK_SECRET'];
    try {
      expect((await post(e.body, e.signature)).status).toBe(404);
    } finally {
      process.env['STRIPE_WEBHOOK_SECRET'] = TEST_WEBHOOK_SECRET;
    }
  });
});

describe('Checkout and portal', () => {
  const checkout = async () =>
    run((await import('../../app/settings/billing/actions')).startCheckoutAction);
  const portal = async () =>
    run((await import('../../app/settings/billing/actions')).openPortalAction);
  const names = () => stripe.calls.map((c) => c.name);

  it('an owner gets to Checkout with one customer, our addresses and no trust in the request', async () => {
    const p = await company();
    as(p);
    hoisted.headers.set('host', 'evil.example');
    hoisted.headers.set('x-forwarded-host', 'evil.example');
    expect((await checkout()).redirect).toBe('https://checkout.stripe.test/session');
    expect((await checkout()).redirect).toBe('https://checkout.stripe.test/session');
    expect(names().filter((n) => n === 'createCustomer')).toHaveLength(1);
    expect(stripe.calls[0]?.input).toEqual({ tenantId: p.tenantId, email: p.email });
    expect(stripe.calls.at(-1)?.input).toMatchObject({
      tenantId: p.tenantId,
      lookupKey: PLANS.pro.lookupKey,
      successUrl: 'https://durchschlag.test/settings/billing?notice=checkout-done',
      cancelUrl: 'https://durchschlag.test/settings/billing?notice=checkout-cancelled',
    });
    expect((await events(p)).map((e) => e.action)).toEqual([
      'billing.checkout_started',
      'billing.checkout_started',
    ]);
    // Coming back from Checkout is not a payment.
    expect(await count('subscriptions WHERE tenant_id = $1', [p.tenantId])).toBe(0);
  });

  it('needs a recent sign-in; a member and an advisor get nowhere', async () => {
    const p = await company();
    as(p);
    await sql(
      `UPDATE sessions SET authenticated_at = now() - interval '16 minutes' WHERE user_id = $1`,
      [p.userId],
    );
    for (const action of [checkout, portal])
      expect((await action()).redirect).toBe('/settings/billing?notice=step-up');
    for (const role of ['member', 'advisor'] as const) {
      as(await person(p.tenantId, role));
      for (const action of [checkout, portal])
        expect((await action()).redirect, role).toBe('/settings/billing?notice=forbidden');
    }
    expect(stripe.calls).toEqual([]);
    expect(await events(p)).toEqual([]);
  });

  it('sells no second subscription, also while the webhook is still on its way', async () => {
    const p = await company();
    as(p);
    await checkout();
    const id = [...stripe.customers.keys()][0] ?? '';
    stripe.customers.set(id, {
      tenantId: p.tenantId,
      deleted: false,
      subscriptions: [fakeSubscription({ tenantId: p.tenantId })],
    });
    expect((await checkout()).redirect).toBe('/settings/billing?notice=already-subscribed');
    await makePro(env.migratorUrl, p.tenantId, { status: 'past_due', pastDueDays: 1 });
    stripe.calls.length = 0;
    expect((await checkout()).redirect).toBe('/settings/billing?notice=already-subscribed');
    expect(stripe.calls).toEqual([]);
  });

  it('opens the portal for the own customer; without one, or without Stripe, it says so', async () => {
    const p = await company();
    as(p);
    expect((await portal()).redirect).toBe('/settings/billing?notice=no-customer');
    await checkout();
    expect((await portal()).redirect).toBe('https://portal.stripe.test/session');
    expect(stripe.calls.at(-1)?.input).toMatchObject({
      customerId: [...stripe.customers.keys()][0],
      returnUrl: 'https://durchschlag.test/settings/billing',
    });
    expect((await events(p)).at(-1)?.action).toBe('billing.portal_opened');
    hoisted.gateway.current = undefined;
    for (const action of [checkout, portal])
      expect((await action()).redirect).toBe('/settings/billing?notice=billing-off');
  });

  it('a failure of Stripe is a notice, and the log line has no message in it', async () => {
    const log = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    as(await company());
    stripe.failWith = new Error('secret detail rk_test_abc');
    expect((await checkout()).redirect).toBe('/settings/billing?notice=billing-failed');
    const written = log.mock.calls.map(([chunk]) => String(chunk)).join('');
    expect(JSON.parse(written)).toMatchObject({ msg: 'billing failed', code: 'Error' });
    expect(written).not.toMatch(/secret|rk_test/);
    log.mockRestore();
  });
});

describe('the limits, at the action', () => {
  it('finalize: Free stops after five, says so, changes nothing and logs it; Pro goes on', async () => {
    const p = await company();
    as(p);
    await useInvoices(p, PLANS.free.invoicesPerMonth - 1);
    const [fifth, sixth] = [await validated(p), await validated(p)];
    expect((await finalize(fifth)).status).toBe('finalized');
    expect(await finalize(sixth)).toEqual({
      status: 'limit',
      limit: 5,
      plan: 'free',
      canUpgrade: true,
    });
    expect(await count(`invoices WHERE id = $1 AND status = 'validated'`, [sixth])).toBe(1);
    expect(await count(`jobs WHERE payload ->> 'invoiceId' = $1`, [sixth])).toBe(0);
    expect((await events(p)).at(-1)).toMatchObject({
      action: 'billing.limit_hit',
      payload: { limit: 'invoices', plan: 'free' },
    });
    // A second click on the finalized one still answers with its number.
    expect((await finalize(fifth)).status).toBe('already');
    await makePro(env.migratorUrl, p.tenantId);
    expect((await finalize(sixth)).status).toBe('finalized');
  });

  it('finalize: Pro has its limit too, and no bigger plan is offered', async () => {
    const p = await company();
    as(p);
    await makePro(env.migratorUrl, p.tenantId);
    await useInvoices(p, PLANS.pro.invoicesPerMonth);
    expect(await finalize(await validated(p))).toMatchObject({
      status: 'limit',
      canUpgrade: false,
    });
  });

  it('finalize: parallel clicks on different invoices cannot pass the limit together', async () => {
    const p = await company();
    as(p);
    await useInvoices(p, PLANS.free.invoicesPerMonth - 1);
    const ids = await Promise.all([1, 2, 3, 4].map(() => validated(p)));
    const results = await Promise.all(ids.map(finalize));
    expect(results.map((r) => r.status).sort()).toEqual(['finalized', 'limit', 'limit', 'limit']);
  });

  it('a Storno is never blocked and never counted', async () => {
    const p = await company();
    as(p);
    const original = await validated(p);
    expect((await finalize(original)).status).toBe('finalized');
    await useInvoices(p, 10);
    const { stornoAction } = await import('../../app/invoices/[id]/actions');
    const made = await stornoAction(original, 'Falscher Betrag');
    if (made.status !== 'ok') throw new Error(made.status);
    await sql(`UPDATE invoices SET status = 'reviewed', review_round = 1 WHERE id = $1`, [made.id]);
    await sql(`UPDATE invoices SET status = 'validated' WHERE id = $1`, [made.id]);
    await sql(
      `INSERT INTO invoice_validations (tenant_id, invoice_id, round, outcome, master_updated_at)
       SELECT $1, $2, 1, 'passed', updated_at FROM tenant_master_data WHERE tenant_id = $1`,
      [p.tenantId, made.id],
    );
    expect((await finalize(made.id)).status).toBe('finalized');
  });

  it('a failed payment keeps Pro for seven days, not longer', async () => {
    const p = await company();
    as(p);
    await useInvoices(p, 5);
    await makePro(env.migratorUrl, p.tenantId, { status: 'past_due', pastDueDays: 8 });
    const id = await validated(p);
    expect((await finalize(id)).status).toBe('limit');
    await makePro(env.migratorUrl, p.tenantId, { status: 'past_due', pastDueDays: 6 });
    expect((await finalize(id)).status).toBe('finalized');
  });

  it('invite: Free has three seats, open invitations included; Pro has more', async () => {
    const p = await company();
    as(p);
    const team = await import('../../app/settings/team/actions');
    const invite = (email: string) =>
      run(() => team.inviteAction(form({ email, role: 'member', days: '30' })));
    const [x, y, z] = [1, 2, 3].map(() => `i-${randomUUID().slice(0, 8)}@example.test`);
    expect((await invite(x ?? '')).redirect).toBe('/settings/team?notice=invited');
    expect((await invite(y ?? '')).redirect).toBe('/settings/team?notice=invited');
    expect((await invite(z ?? '')).redirect).toBe('/settings/team?notice=seat-limit');
    expect(await count('invites WHERE email = $1', [z])).toBe(0);
    expect((await events(p)).at(-1)?.payload).toEqual({ limit: 'seats', plan: 'free' });

    // Sending an open one again takes no seat. An expired one gave its seat back; once that is taken, it stays out.
    const idOf = async (email = '') =>
      (await sql<{ id: string }>('SELECT id FROM invites WHERE email = $1', [email])).rows[0]?.id ??
      '';
    const resend = async (id: string) =>
      (await run(() => team.resendInviteAction(form({ id })))).redirect;
    expect(await resend(await idOf(x))).toBe('/settings/team?notice=invite-resent');
    await sql(`UPDATE invites SET expires_at = now() - interval '1 minute' WHERE email = $1`, [x]);
    expect((await invite(z ?? '')).redirect).toBe('/settings/team?notice=invited');
    expect(await resend(await idOf(x))).toBe('/settings/team?notice=seat-limit');

    await makePro(env.migratorUrl, p.tenantId);
    expect(await resend(await idOf(x))).toBe('/settings/team?notice=invite-resent');
  });

  it('invite: parallel invitations cannot pass the limit together', async () => {
    const p = await company();
    as(p);
    const { inviteAction } = await import('../../app/settings/team/actions');
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        run(() =>
          inviteAction(
            form({ email: `p${String(n)}-${p.userId}@example.test`, role: 'member', days: '30' }),
          ),
        ),
      ),
    );
    expect(results.filter((r) => r.redirect?.endsWith('=invited'))).toHaveLength(2);
    expect(results.filter((r) => r.redirect?.endsWith('=seat-limit'))).toHaveLength(3);
  });

  it('a downgrade deletes nothing: more members than seats all stay and keep working', async () => {
    const p = await company();
    await makePro(env.migratorUrl, p.tenantId);
    const people = [];
    for (let i = 0; i < 4; i += 1) people.push(await person(p.tenantId, 'member'));
    await makePro(env.migratorUrl, p.tenantId, { status: 'canceled' });
    expect(await count('memberships WHERE tenant_id = $1', [p.tenantId])).toBe(5);
    as(people[3] ?? p);
    expect((await finalize(await validated(p))).status).toBe('finalized');
  });
});

describe('GoBD: reading, downloading and exporting is never blocked', () => {
  const STATES = ['canceled', 'unpaid', 'past_due', 'incomplete_expired'] as const;

  it.each(STATES)('with the subscription %s and every limit used up', async (status) => {
    const owner = await company();
    as(owner);
    const id = await validated(owner);
    expect((await finalize(id)).status).toBe('finalized');
    // The file, as the render job would archive it.
    const { artifactKey, createLocalStorage } = await import('@durchschlag/storage');
    const { createHash } = await import('node:crypto');
    const pdf = Buffer.from(`%PDF-${id}`);
    const sha = createHash('sha256').update(pdf).digest('hex');
    const key = artifactKey(owner.tenantId, sha, 'pdf');
    await createLocalStorage(files).write(key, pdf);
    const artifact = randomUUID();
    await sql(
      `INSERT INTO invoice_artifacts (tenant_id, id, invoice_id, kind, format, sha256, size_bytes, storage_key)
       VALUES ($1, $2, $3, 'pdf', 'zugferd', $4, $5, $6)`,
      [owner.tenantId, artifact, id, sha, pdf.length, key],
    );
    await sql(`UPDATE invoices SET artifacts_status = 'ready' WHERE id = $1`, [id]);

    await makePro(env.migratorUrl, owner.tenantId, {
      status,
      ...(status === 'past_due' ? { pastDueDays: 60 } : {}),
    });
    await useInvoices(owner, 500);
    const people = {
      owner,
      member: await person(owner.tenantId, 'member'),
      advisor: await person(owner.tenantId, 'advisor'),
    };
    // The limit really is in force.
    expect((await finalize(await validated(owner))).status).toBe('limit');

    const { default: ListPage } = await import('../../app/invoices/(list)/page');
    const { default: InvoicePage } = await import('../../app/invoices/[id]/page');
    const { downloadUrlAction } = await import('../../app/invoices/[id]/actions');
    const { requestExportAction } = await import('../../app/invoices/actions');
    const { GET } = await import('../../app/api/invoices/artifacts/[artifactId]/route');
    for (const [role, p] of Object.entries(people)) {
      as(p);
      expect(render(await ListPage({ searchParams: Promise.resolve({}) })), role).toContain(
        'RE-2026-0001',
      );
      expect(render(await InvoicePage({ params: Promise.resolve({ id }) })), role).toContain(
        'RE-2026-0001',
      );
      const url = await downloadUrlAction(artifact);
      if (url.status !== 'ok') throw new Error(`${role}: ${url.status}`);
      const file = await GET(new Request(`http://localhost${url.url}`), {
        params: Promise.resolve({ artifactId: artifact }),
      });
      expect(file.status, role).toBe(200);
      expect(Buffer.from(await file.arrayBuffer()).equals(pdf), role).toBe(true);
      for (const kind of ['gobd', 'csv'])
        expect((await requestExportAction({ kind, ids: [id] })).status, `${role} ${kind}`).toBe(
          'ok',
        );
    }
  });

  it('no code that reads or exports knows about plans', () => {
    const app = join(import.meta.dirname, '../../app');
    const worker = join(import.meta.dirname, '../../../worker/src');
    const readers = [
      join(app, 'invoices/actions.ts'),
      join(app, 'invoices/(list)/page.tsx'),
      join(app, 'invoices/[id]/page.tsx'),
      ...readdirSync(join(app, 'api/invoices'), { recursive: true })
        .map(String)
        .filter((f) => f.endsWith('route.ts'))
        .map((f) => join(app, 'api/invoices', f)),
      join(worker, 'export.ts'),
      join(worker, 'render.ts'),
    ];
    expect(readers.length).toBeGreaterThan(8);
    for (const file of readers)
      expect(readFileSync(file, 'utf8'), file).not.toMatch(
        /billing|effectivePlan|getSubscription|Limit\(/,
      );
  });
});

describe('the billing page', () => {
  const page = async (notice?: string) => {
    const { default: BillingPage } = await import('../../app/settings/billing/page');
    return run(() =>
      BillingPage({ searchParams: Promise.resolve(notice === undefined ? {} : { notice }) }),
    );
  };

  it('always shows the test-mode banner, in both languages, word for word', async () => {
    as(await company());
    const view = (await page()).value;
    expect(render(view)).toContain(
      'Testmodus – es wird nichts berechnet. Testkarte 4242 4242 4242 4242.',
    );
    expect(render(view, en)).toContain(
      'Test mode – nothing is charged. Test card 4242 4242 4242 4242.',
    );
  });

  it('shows plan and usage from our database, without asking Stripe', async () => {
    const p = await company();
    as(p);
    await useInvoices(p, 3);
    const free = render((await page()).value);
    expect(free).toContain('aria-valuetext="3 von 5"');
    expect(free).toContain('aria-valuetext="1 von 3"');
    expect(free).toContain('Auf Pro wechseln');
    await makePro(env.migratorUrl, p.tenantId);
    const pro = render((await page()).value);
    expect(pro).toContain('aria-valuetext="3 von 200"');
    expect(pro).not.toContain('Auf Pro wechseln');
    expect(stripe.calls).toEqual([]);
  });

  it('coming back from Checkout claims nothing before the plan has changed', async () => {
    const p = await company();
    as(p);
    expect(render((await page('checkout-done')).value)).toContain(
      'warten noch auf die Bestätigung',
    );
    await makePro(env.migratorUrl, p.tenantId);
    expect(render((await page('checkout-done')).value)).toContain('Ihr Tarif ist jetzt Pro');
  });

  it('a member reads it without buttons, for an advisor it does not exist', async () => {
    const p = await company();
    as(await person(p.tenantId, 'member'));
    const html = render((await page()).value);
    expect(html).toContain('Nur Inhaber:innen ändern den Tarif');
    expect(html).not.toContain('<button');
    as(await person(p.tenantId, 'advisor'));
    expect((await page()).redirect).toBe('/404');
  });
});
