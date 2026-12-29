import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { BillingGateway } from '@durchschlag/billing';
import { createFakeStripe } from '@durchschlag/billing/testing';
import { DEMO_LIMITS } from '@durchschlag/core';
import {
  createDb,
  DEMO_MASTER_DATA,
  demoSandbox,
  hashToken,
  newToken,
  resolveSession,
  startDemo,
} from '@durchschlag/db';
import { NextIntlClientProvider } from 'next-intl';
import pg from 'pg';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import de from '../../messages/de.json';
import { SESSION_COOKIE } from '../auth/config';
import { pdfBytes } from '../intake/test-support/files';
import { valuesOf } from '../settings/company-form';

// What a visitor may do inside a sandbox (ADR-0006), through the real actions and routes: the limits, also when many
// requests arrive at once, and what is only explained because the demo sends no mail and never calls Stripe.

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
vi.mock('../billing/server', async (original) => ({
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
const files = mkdtempSync(join(tmpdir(), 'durchschlag-demo-rules-'));
let stripe = createFakeStripe();

beforeAll(() => {
  process.env['DATABASE_URL'] = env.appUrl;
  process.env['RATE_LIMIT_SECRET'] = 'k'.repeat(40);
  process.env['FILE_URL_SECRET'] = 'f'.repeat(40);
  process.env['DURCHSCHLAG_STORAGE_DIR'] = files; // never the storage of the development stack
  process.env['DURCHSCHLAG_UPLOADS'] = '1';
  process.env['APP_BASE_URL'] = 'https://durchschlag.test';
});
afterAll(async () => {
  await db.close();
  rmSync(files, { recursive: true, force: true });
});
beforeEach(() => {
  hoisted.jar.clear();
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
const count = async (text: string, values: unknown[] = []) =>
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
const render = (element: unknown) =>
  renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale: 'de',
      messages: de,
      children: element as ReactElement,
    }),
  );

/** A sandbox whose seed is over, and its visitor as the caller of the next requests. */
async function visitor(seeded = 0): Promise<{ tenantId: string; userId: string }> {
  const secret = newToken();
  const result = await db.withAnonymous((tx) =>
    startDemo(tx, {
      tokenHash: randomBytes(32),
      ipBucket: `d:${randomUUID()}`,
      sessionHash: hashToken(secret),
      previousHash: null,
      companyName: 'Bäckerei Muster GmbH',
    }),
  );
  const info = await db.withAnonymous((tx) => resolveSession(tx, hashToken(secret), 3600));
  if (result !== 'started' || !info?.tenantId) throw new Error(result);
  await sql('INSERT INTO tenant_master_data (tenant_id, master) VALUES ($1, $2)', [
    info.tenantId,
    JSON.stringify(DEMO_MASTER_DATA),
  ]);
  await finalized(info.tenantId, seeded);
  await sql(
    `UPDATE demo_sandboxes SET seed_state = 'ready', seeded_invoices = $2 WHERE tenant_id = $1`,
    [info.tenantId, seeded],
  );
  hoisted.jar.set(SESSION_COOKIE, secret);
  return { tenantId: info.tenantId, userId: info.userId };
}
const sandboxOf = (v: { tenantId: string; userId: string }) => db.withTenant(v, demoSandbox);

/** Lets the audit log say that `n` invoices were finalized. */
const finalized = (tenantId: string, n: number) =>
  sql(
    `SELECT app.audit_append($1, 'invoice.finalized', 'invoice', gen_random_uuid(), '{"type":"380"}')
       FROM generate_series(1, $2::int)`,
    [tenantId, n],
  );
async function validated(tenantId: string): Promise<string> {
  const id = randomUUID();
  await sql(
    `INSERT INTO invoices (tenant_id, id, status, document_type, draft, review_round)
     VALUES ($1, $2, 'validated', '380', $3, 1)`,
    [
      tenantId,
      id,
      JSON.stringify({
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
      }),
    ],
  );
  await sql(
    `INSERT INTO invoice_validations (tenant_id, invoice_id, round, outcome, master_updated_at)
     SELECT $1, $2, 1, 'passed', updated_at FROM tenant_master_data WHERE tenant_id = $1`,
    [tenantId, id],
  );
  return id;
}

const ROUTES = {
  upload: () => import('../../app/api/invoices/uploads/route'),
  receive: () => import('../../app/api/incoming/uploads/route'),
};
async function send(route: keyof typeof ROUTES, bytes: Uint8Array): Promise<[number, string]> {
  const { POST } = await ROUTES[route]();
  const response = await POST(
    new Request('http://localhost/api', {
      method: 'POST',
      body: Buffer.from(bytes),
      headers: { 'x-file-name': 'rechnung.pdf' },
    }),
  );
  const body = (await response.json()) as { error?: string };
  return [response.status, body.error ?? ''];
}
const pdf = () => pdfBytes({ extra: `% ${randomUUID()}\n` });

describe('the request id (ADR-0022)', () => {
  const traces = async (tenantId: string, type: string) =>
    (
      await sql<{ trace_id: string }>(
        'SELECT trace_id FROM jobs WHERE tenant_id = $1 AND type = $2',
        [tenantId, type],
      )
    ).rows.map((r) => r.trace_id);

  it('of an upload or a received file is the trace id of its job, and in the answer', async () => {
    const me = await visitor();
    // What the client sends is not used.
    hoisted.headers.set('x-request-id', 'f'.repeat(32));
    for (const [route, type] of [
      ['upload', 'convert'],
      ['receive', 'receive'],
    ] as const) {
      const { POST } = await ROUTES[route]();
      const response = await POST(
        new Request('http://localhost/api', {
          method: 'POST',
          body: Buffer.from(pdf()),
          headers: { 'x-file-name': 'rechnung.pdf', 'x-request-id': 'f'.repeat(32) },
        }),
      );
      expect(response.status).toBe(202);
      const id = response.headers.get('x-request-id');
      expect(id).toMatch(/^[0-9a-f]{32}$/);
      expect(id).not.toBe('f'.repeat(32));
      expect(await traces(me.tenantId, type)).toEqual([id]);
    }
    hoisted.headers.delete('x-request-id');
  });

  it('of an export is the trace id of its job: the action has it from the header of proxy.ts', async () => {
    const { requestExportAction } = await import('../../app/invoices/actions');
    const me = await visitor();
    const { finalizeAction } = await import('../../app/invoices/[id]/actions');
    const invoiceId = await validated(me.tenantId);
    expect((await finalizeAction(invoiceId)).status).toBe('finalized');
    // The worker's part: an export takes invoices whose files are archived.
    const sha = 'c'.repeat(64);
    await sql(
      `INSERT INTO invoice_artifacts (tenant_id, id, invoice_id, kind, format, sha256, size_bytes, storage_key)
       VALUES ($1, $2, $3, 'pdf', 'zugferd', $4, 10, $5)`,
      [me.tenantId, randomUUID(), invoiceId, sha, `${me.tenantId}/artifacts/${sha}`],
    );
    await sql(`UPDATE invoices SET artifacts_status = 'ready' WHERE id = $1`, [invoiceId]);
    const id = 'a1'.repeat(16);
    hoisted.headers.set('x-request-id', id);
    try {
      const result = await requestExportAction({
        kind: 'gobd',
        ids: [invoiceId],
      });
      expect(result.status).toBe('ok');
    } finally {
      hoisted.headers.delete('x-request-id');
    }
    expect(await traces(me.tenantId, 'export')).toEqual([id]);
  });
});

describe('uploads of a sandbox', () => {
  it('twice the allowed number at once, over both routes: exactly the limit gets through', async () => {
    const me = await visitor();
    const answers = await Promise.all(
      Array.from({ length: DEMO_LIMITS.uploads * 2 }, (_, i) =>
        send(i % 2 === 0 ? 'upload' : 'receive', pdf()),
      ),
    );
    expect(answers.filter(([status]) => status === 202)).toHaveLength(DEMO_LIMITS.uploads);
    expect(answers.filter(([status]) => status !== 202)).toEqual(
      Array.from({ length: DEMO_LIMITS.uploads }, () => [429, 'demo_limit']),
    );
    expect(await count('documents WHERE tenant_id = $1', [me.tenantId])).toBe(DEMO_LIMITS.uploads);
    expect((await sandboxOf(me))?.uploadsUsed).toBe(DEMO_LIMITS.uploads);
  });

  it('a refused file costs nothing, and the size limit is the one of the demo', async () => {
    const me = await visitor();
    for (const route of ['upload', 'receive'] as const) {
      expect((await send(route, Buffer.from('just text')))[0]).toBe(422);
      // No Content-Length on this request: the limit holds while the body is read.
      const big = Buffer.concat([pdf(), Buffer.alloc(DEMO_LIMITS.uploadMaxBytes)]);
      expect(await send(route, big)).toEqual([413, 'demo_too_large']);
    }
    expect((await sandboxOf(me))?.uploadsUsed).toBe(0);
    expect(await count('documents WHERE tenant_id = $1', [me.tenantId])).toBe(0);
  });
});

describe('finalizing in a sandbox', () => {
  it('counts the visitor’s own invoices, not the prepared ones, also for parallel clicks', async () => {
    const { finalizeAction } = await import('../../app/invoices/[id]/actions');
    const me = await visitor(3);
    await finalized(me.tenantId, DEMO_LIMITS.finalizedInvoices - 1);
    const ids = await Promise.all([1, 2, 3].map(() => validated(me.tenantId)));
    const results = await Promise.all(ids.map((id) => finalizeAction(id)));
    expect(results.map((r) => r.status).sort()).toEqual(['finalized', 'limit', 'limit']);
    expect(results.find((r) => r.status === 'limit')).toEqual({
      status: 'limit',
      limit: DEMO_LIMITS.finalizedInvoices,
      plan: 'free',
      canUpgrade: false,
      demo: true,
    });
  });
});

describe('exports of a sandbox', () => {
  it('a refused export costs nothing; after the last one the answer says so', async () => {
    const { requestExportAction } = await import('../../app/invoices/actions');
    const me = await visitor();
    const ask = () => requestExportAction({ kind: 'csv', from: '2026-01-01', to: '2026-12-31' });
    expect(await ask()).toEqual({ status: 'empty' });
    expect((await sandboxOf(me))?.exportsUsed).toBe(0);
    await sql('UPDATE demo_sandboxes SET exports_used = $2 WHERE tenant_id = $1', [
      me.tenantId,
      DEMO_LIMITS.exports,
    ]);
    expect(await ask()).toEqual({ status: 'demo_limit' });
  });
});

describe('what the demo only explains', () => {
  it('team, plan and IBAN: nothing changes, no mail, no call to Stripe, although the start was seconds ago', async () => {
    const team = await import('../../app/settings/team/actions');
    const billing = await import('../../app/settings/billing/actions');
    const { saveCompanyAction } = await import('../../app/settings/company/actions');
    const me = await visitor();
    const mails = await count('email_outbox');

    const person = form({
      email: 'neu@example.test',
      role: 'member',
      userId: me.userId,
      id: randomUUID(),
    });
    for (const action of [
      team.inviteAction,
      team.resendInviteAction,
      team.changeRoleAction,
      team.removeMemberAction,
    ]) {
      expect((await run(() => action(person))).redirect).toBe('/settings/team?notice=demo');
    }
    for (const action of [billing.startCheckoutAction, billing.openPortalAction]) {
      expect((await run(() => action())).redirect).toBe('/settings/billing?notice=demo');
    }
    const values = valuesOf(DEMO_MASTER_DATA);
    const save = (changes: Record<string, string>) =>
      saveCompanyAction({ status: 'idle' }, form({ ...values, ...changes }));
    expect((await save({ iban: 'DE02 1203 0000 0000 2020 51' })).status).toBe('demo');
    // Everything else about the company can be tried out.
    expect((await save({ name: 'Andere Bäckerei GmbH' })).status).toBe('saved');

    expect(stripe.calls).toEqual([]);
    expect(await count('email_outbox')).toBe(mails);
    expect(await count('invites WHERE tenant_id = $1', [me.tenantId])).toBe(0);
    expect(await count('memberships WHERE tenant_id = $1', [me.tenantId])).toBe(1);
    const stored = await sql<{ iban: string }>(
      `SELECT master #>> '{payment,iban}' AS iban FROM tenant_master_data WHERE tenant_id = $1`,
      [me.tenantId],
    );
    expect(stored.rows[0]?.iban).toBe(DEMO_MASTER_DATA.payment.iban);
  });

  it('the pages say so, without buttons and without the technical address', async () => {
    const { default: BillingPage } = await import('../../app/settings/billing/page');
    const { default: TeamPage } = await import('../../app/settings/team/page');
    const me = await visitor(3);
    await finalized(me.tenantId, 2);
    const searchParams = Promise.resolve({});
    const billing = render(await BillingPage({ searchParams }));
    expect(billing).toContain(de.settings.billing.demo);
    expect(billing).toContain(`aria-valuetext="2 von ${String(DEMO_LIMITS.finalizedInvoices)}"`);
    expect(billing).not.toContain('<button');
    const team = render(await TeamPage({ searchParams }));
    expect(team).toContain(de.settings.team.demoNote);
    expect(team).not.toContain('sandbox.invalid');
    expect(team).not.toContain('<button');
  });

  it('the frame knows the end of the sandbox; ending it leads back to the start', async () => {
    const { accountView } = await import('../auth/shell');
    const { signOutAction } = await import('../../app/account-actions');
    const me = await visitor();
    const demo = (await accountView())?.demo;
    expect(demo).toMatchObject({ ready: true, incomplete: false });
    expect(demo?.expiresAt).toEqual((await sandboxOf(me))?.expiresAt);
    expect((await run(() => signOutAction())).redirect).toBe('/demo');
    expect(
      await count('demo_sandboxes WHERE tenant_id = $1 AND expires_at <= now()', [me.tenantId]),
    ).toBe(1);
  });
});
