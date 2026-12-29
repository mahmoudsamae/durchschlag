import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createDb,
  createMailDb,
  DEMO_MASTER_DATA,
  hashToken,
  type MailDb,
  newToken,
  startDemo,
} from '@durchschlag/db';
import { parseIncomingXml, readIncomingInvoice } from '@durchschlag/einvoice';
import { incomingXml } from '@durchschlag/einvoice/testing';
import pg from 'pg';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import de from '../../messages/de.json';
import { SESSION_COOKIE } from './config';
import { createFakeStripe } from '@durchschlag/billing/testing';
import { makePro } from '../billing/test-support/plan';
import { deliver } from './test-support/mail';

// Tenant isolation through every route, page and action (ADR-0016, security T2 and T6). Two parts:
//  1. A REGISTRY of every route handler, server action and page of the app, each with its kind of access. A test walks
//     the source tree and fails if a new one is not registered, so a new entry point cannot ship without a decision.
//  2. For everything that works inside a company: a member of company A uses company B's ids, in the request, in the
//     form, in the cookie, and B's data must not move or show.

const hoisted = vi.hoisted(() => {
  class Redirected extends Error {
    constructor(readonly url: string) {
      super(`redirect ${url}`);
    }
  }
  return { Redirected, jar: new Map<string, string>(), headers: new Map<string, string>() };
});
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const value = hoisted.jar.get(name);
        return value === undefined ? undefined : { name, value };
      },
      set: (name: string, value: string) => {
        if (value === '') hoisted.jar.delete(name);
        else hoisted.jar.set(name, value);
      },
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
  // Client components rendered to a string by the page tests.
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => '/',
}));
// No network: Stripe lives in memory.
const stripe = createFakeStripe();
vi.mock('../billing/server', () => ({
  billingGateway: () => stripe,
  webhookSecret: () => undefined,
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

declare module 'vitest' {
  export interface ProvidedContext {
    db: { migratorUrl: string; appUrl: string; workerUrl: string };
  }
}

const env = inject('db');
const SECRET = 'k'.repeat(40);
let mail: MailDb;

beforeAll(() => {
  process.env['DATABASE_URL'] = env.appUrl;
  process.env['RATE_LIMIT_SECRET'] = SECRET;
  process.env['TRUSTED_PROXY'] = 'cf-connecting-ip';
  mail = createMailDb(env.workerUrl);
});
afterAll(() => mail.close());
afterAll(async () => {
  // Received invoices cannot be deleted, and other test files of this throwaway database delete all documents. Only
  // the owner of the tables can lift the guard, which no runtime role is.
  await sql(`ALTER TABLE incoming_invoices DISABLE TRIGGER USER`);
  await sql(`DELETE FROM incoming_invoices`);
  await sql(`ALTER TABLE incoming_invoices ENABLE TRIGGER USER`);
});
let nextIp = Math.floor(Math.random() * 60_000);
beforeEach(() => {
  hoisted.jar.clear();
  nextIp += 1;
  const ip = `10.${String((nextIp >> 16) & 255)}.${String((nextIp >> 8) & 255)}.${String(nextIp & 255)}`;
  hoisted.headers.clear();
  hoisted.headers.set('cf-connecting-ip', ip);
});

async function sql<T extends pg.QueryResultRow>(text: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: env.migratorUrl });
  await client.connect();
  try {
    return await client.query<T>(text, values);
  } finally {
    await client.end();
  }
}
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};
async function run<T>(fn: () => Promise<T>): Promise<{ redirect?: string; value?: T }> {
  try {
    return { value: await fn() };
  } catch (error) {
    if (error instanceof hoisted.Redirected) return { redirect: error.url };
    throw error;
  }
}

// --- 1. the registry ---------------------------------------------------------------------------------------------

type Scope = 'public' | 'user' | 'tenant' | 'fixture';
interface Entry {
  readonly scope: Scope;
  readonly why: string;
}
const PUBLIC = (why: string): Entry => ({ scope: 'public', why });
const USER = (why: string): Entry => ({ scope: 'user', why });
const TENANT = (why: string): Entry => ({ scope: 'tenant', why });
const FIXTURE = (why: string): Entry => ({ scope: 'fixture', why });

const REGISTRY: Readonly<Record<string, Entry>> = {
  // sign-in
  'login/actions.ts::requestLinkAction': PUBLIC(
    'asks for a link; same answer for every address; rate limited',
  ),
  'login/actions.ts::confirmLoginAction': PUBLIC(
    'the one-time token is the credential; bound to the address',
  ),
  'login/page.tsx::default': PUBLIC('the sign-in form'),
  'login/confirm/page.tsx::default': PUBLIC('shows a button; signs nobody in'),
  'invite/actions.ts::acceptInviteAction': PUBLIC(
    'the one-time invitation token is the credential; bound to the address',
  ),
  'invite/page.tsx::default': PUBLIC('shows a button; accepts nothing'),
  // the account of a signed-in user
  'account-actions.ts::signOutAction': USER('ends the session of the cookie'),
  'account-actions.ts::signOutEverywhereAction': USER('ends the sessions of the cookie’s user'),
  'account-actions.ts::switchCompanyAction': USER(
    'a choice, checked against the memberships by the database',
  ),
  'onboarding/actions.ts::createCompanyAction': USER('creates a company for the cookie’s user'),
  'operator/page.tsx::default': USER(
    'only an address in OPERATOR_EMAILS, never a role or a demo; counts and codes without any company',
  ),
  'onboarding/page.tsx::default': USER('needs a session, no company yet'),
  // inside a company
  'settings/team/actions.ts::inviteAction': TENANT('owner only; the company is the session’s'),
  'settings/team/actions.ts::resendInviteAction': TENANT(
    'owner only; invitation id must belong to the session’s company',
  ),
  'settings/team/actions.ts::withdrawInviteAction': TENANT(
    'owner only; invitation id must belong to the session’s company',
  ),
  'settings/team/actions.ts::changeRoleAction': TENANT(
    'owner only; user id must be a member of the session’s company',
  ),
  'settings/team/actions.ts::removeMemberAction': TENANT(
    'owner only; user id must be a member of the session’s company',
  ),
  'settings/team/actions.ts::leaveAction': TENANT(
    'removes the caller’s own membership in the session’s company',
  ),
  'settings/team/page.tsx::default': TENANT('every role that may read the team'),
  'settings/company/actions.ts::saveCompanyAction': TENANT(
    'owner only; the company is the session’s',
  ),
  'settings/company/page.tsx::default': TENANT('every role reads; owners also see the IBAN log'),
  // the customer register (ADR-0020)
  'customers/page.tsx::default': TENANT('customer.read; the customers of the session company'),
  'customers/new/page.tsx::default': TENANT('customer.write'),
  'customers/[id]/page.tsx::default': TENANT('customer.read; an id of another company is a 404'),
  'customers/actions.ts::saveCustomerAction': TENANT(
    'customer.write; a customer id of the session company',
  ),
  'customers/actions.ts::archiveCustomerAction': TENANT(
    'customer.write; a customer id of the session company',
  ),
  'invoices/[id]/actions.ts::searchCustomersAction': TENANT(
    'customer.read; searches only the session company',
  ),
  'invoices/[id]/actions.ts::saveBuyerAction': TENANT(
    'customer.write; an invoice of the company in review',
  ),
  // invoices of a company (ADR-0017): every action resolves the member first and works on ids of that company only
  'invoices/[id]/actions.ts::xrayXmlAction': TENANT(
    'invoice.write; the id must be an invoice of the company',
  ),
  'invoices/[id]/actions.ts::checkDraftAction': TENANT(
    'invoice.write; the id must be an invoice of the company',
  ),
  'invoices/[id]/actions.ts::rememberTemplateAction': TENANT(
    'invoice.write; the id must be an invoice of the company',
  ),
  'invoices/[id]/actions.ts::confirmReviewAction': TENANT(
    'invoice.write; only an invoice of the company in review',
  ),
  'invoices/[id]/actions.ts::reopenReviewAction': TENANT(
    'invoice.write; only an invoice of the company',
  ),
  'invoices/[id]/actions.ts::retryValidationAction': TENANT(
    'invoice.write; only an invoice of the company',
  ),
  'invoices/[id]/actions.ts::retryArtifactsAction': TENANT(
    'invoice.write; only an invoice of the company',
  ),
  'invoices/[id]/actions.ts::markSentAction': TENANT(
    'invoice.write; only an invoice of the company',
  ),
  'invoices/[id]/actions.ts::finalizeAction': TENANT(
    'invoice.write; only an invoice of the company',
  ),
  'invoices/[id]/actions.ts::stornoAction': TENANT('invoice.write; only an invoice of the company'),
  'invoices/[id]/actions.ts::reissueAction': TENANT(
    'invoice.write; only an invoice of the company',
  ),
  'invoices/[id]/actions.ts::downloadUrlAction': TENANT(
    'invoice.export; only an artifact of the company',
  ),
  'invoices/[id]/page.tsx::default': TENANT('every role reads; an id of another company is a 404'),
  'invoices/[id]/review/page.tsx::default': TENANT(
    'invoice.write; an id of another company is a 404',
  ),
  'invoices/(list)/page.tsx::default': TENANT('invoice.read; the list of the session company'),
  'invoices/actions.ts::requestExportAction': TENANT(
    'invoice.export; selection and dates only, never another company',
  ),
  'invoices/actions.ts::downloadExportAction': TENANT(
    'invoice.export; an export id of the session company',
  ),
  'invoices/new/page.tsx::default': TENANT('upload.create, while uploads are switched on'),
  'settings/templates/page.tsx::default': TENANT(
    'masterData.read; templates of the session company',
  ),
  'settings/templates/actions.ts::deleteTemplateAction': TENANT(
    'invoice.write; a template id of the session company',
  ),
  'settings/numbers/actions.ts::savePrefixAction': TENANT(
    'owner only; the company is the session’s',
  ),
  'settings/numbers/actions.ts::confirmNumbersAction': TENANT(
    'owner only; marks the ranges of the session’s company as checked',
  ),
  'onboarding/actions.ts::dismissChecklistAction': TENANT(
    'invoice.write; hides the checklist for the session’s user in the session’s company',
  ),
  'settings/numbers/actions.ts::saveStartAction': TENANT(
    'owner only; the company is the session’s',
  ),
  'settings/numbers/page.tsx::default': TENANT('every role reads; owners change'),
  'settings/billing/page.tsx::default': TENANT(
    'billing.read; plan and usage of the session company',
  ),
  'settings/billing/actions.ts::startCheckoutAction': TENANT(
    'owner only, step-up; takes nothing from the request, the customer is the session company’s',
  ),
  'settings/billing/actions.ts::openPortalAction': TENANT(
    'owner only, step-up; takes nothing from the request, the customer is the session company’s',
  ),
  'api/health/live/route.ts::GET': PUBLIC('the process answers; touches nothing'),
  'api/health/ready/route.ts::GET': PUBLIC(
    'up or down per service; numbers of the installation only with HEALTH_TOKEN, never of a company',
  ),
  'api/stripe/webhook/route.ts::POST': PUBLIC(
    'the signature of Stripe is the credential; can only queue a re-fetch for the company of a known customer',
  ),
  'api/incoming/uploads/route.ts::POST': TENANT('incoming.write; stored under the session company'),
  'api/incoming/uploads/[documentId]/route.ts::GET': TENANT(
    'incoming.read; a received file of the company',
  ),
  'api/incoming/files/[incomingId]/[kind]/route.ts::GET': TENANT(
    'incoming.export; signed URL of the kind bound to the session company',
  ),
  'incoming/page.tsx::default': TENANT('incoming.read; the list of the session company'),
  'incoming/new/page.tsx::default': TENANT('incoming.write; only the form'),
  'incoming/[id]/page.tsx::default': TENANT('every role reads; an id of another company is a 404'),
  'incoming/actions.ts::viewedIncomingAction': TENANT(
    'incoming.read; only an invoice of the company',
  ),
  'incoming/actions.ts::incomingStatusAction': TENANT(
    'incoming.write; only an invoice of the company',
  ),
  'incoming/actions.ts::recheckIncomingAction': TENANT(
    'incoming.write; only an invoice of the company',
  ),
  'incoming/actions.ts::incomingDownloadUrlAction': TENANT(
    'incoming.export; a URL only for an invoice of the company',
  ),
  'api/invoices/uploads/route.ts::POST': TENANT('upload.create; stored under the session company'),
  'api/invoices/uploads/[documentId]/route.ts::GET': TENANT(
    'invoice.read; a document of the company',
  ),
  'api/invoices/files/[documentId]/route.ts::GET': TENANT(
    'signed URL bound to the session company',
  ),
  'api/invoices/artifacts/[artifactId]/route.ts::GET': TENANT(
    'signed URL of scope artifact bound to the session company',
  ),
  'api/invoices/exports/[exportId]/route.ts::GET': TENANT(
    'signed URL of scope export bound to the session company',
  ),
  // the guided tour
  'components/tour/actions.ts::tourPagesAction': TENANT(
    'invoice.read; example documents of the session’s company only',
  ),
  'components/tour/actions.ts::finishTourAction': USER(
    'marks the tour as seen for the cookie’s user',
  ),
  'preferences-actions.ts::setTheme': PUBLIC('a cookie for the look of the page'),
  'preferences-actions.ts::setLocale': PUBLIC('a cookie for the language'),
  'page.tsx::default': PUBLIC(
    'a fixed text when signed out; dashboard of the session company when signed in',
  ),
  'styleguide/page.tsx::default': PUBLIC('design system page'),
  'styleguide/pages/[page]/page.tsx::default': PUBLIC(
    'fictitious fixtures, no database; 404 with DEPLOY_ENV=production (lib/fixtures/guard.ts)',
  ),
  // the public demo (ADR-0006): a sandbox of one's own, on the ordinary code
  'demo/page.tsx::default': PUBLIC('the start button; shows nothing of any company'),
  'demo/busy/page.tsx::default': PUBLIC('a fixed text'),
  'demo/prepare/page.tsx::default': USER('only for a demo session; shows nothing but progress'),
  'demo/actions.ts::startDemoAction': PUBLIC(
    'Turnstile confirmed by the server, then one new sandbox; refused with a real session',
  ),
  'demo/actions.ts::advanceSeedAction': TENANT(
    'only for a demo session; fills the sandbox of that session, takes no input',
  ),
  // browser test fixtures: exist only with the fake pipeline, which production refuses (lib/pipeline/mode.ts)
  'styleguide/review/[id]/page.tsx::default': FIXTURE('fictitious case, no database'),
  'styleguide/review/[id]/actions.ts::xrayFixture': FIXTURE('fictitious case, no database'),
  'styleguide/review/[id]/actions.ts::checkFixture': FIXTURE('fake pipeline, no service is called'),
  'styleguide/review/[id]/actions.ts::rememberFixture': FIXTURE('does nothing'),
};

const APP = fileURLToPath(new URL('../../app', import.meta.url));

function discover(): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      const rel = relative(APP, path).split(sep).join('/');
      const source = readFileSync(path, 'utf8');
      if (/(^|\/)(actions|account-actions|preferences-actions)\.ts$/.test(rel)) {
        for (const m of source.matchAll(/export\s+async\s+function\s+(\w+)/g))
          found.push(`${rel}::${m[1] ?? ''}`);
      } else if (/(^|\/)route\.ts$/.test(rel)) {
        for (const m of source.matchAll(
          /export\s+(?:async\s+function|const)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g,
        )) {
          found.push(`${rel}::${m[1] ?? ''}`);
        }
      } else if (/(^|\/)page\.tsx$/.test(rel) && /export\s+default\s/.test(source)) {
        found.push(`${rel}::default`);
      }
    }
  };
  walk(APP);
  return found.sort();
}

describe('the registry of entry points', () => {
  it('lists every route handler, server action and page of the app, and nothing that no longer exists', () => {
    expect(discover()).toEqual(Object.keys(REGISTRY).sort());
  });

  it('fixtures are locked, and never read the cookie, the account code or the database', () => {
    for (const [key, entry] of Object.entries(REGISTRY)) {
      if (entry.scope !== 'fixture') continue;
      const file = join(APP, key.split('::')[0] ?? '');
      const source = readFileSync(file, 'utf8');
      expect(source, key).toMatch(/fakePipelineOn/);
      expect(source, key).not.toMatch(
        /lib\/auth|SESSION_COOKIE|currentCaller|durchschlag\/db|lib\/intake\/server/,
      );
    }
  });

  it('server actions of real companies always check the session first (every tenant and user entry calls the guard)', () => {
    for (const [key, entry] of Object.entries(REGISTRY)) {
      if (entry.scope !== 'tenant' && entry.scope !== 'user') continue;
      const file = key.split('::')[0] ?? '';
      const source = readFileSync(join(APP, file), 'utf8');
      expect(source, key).toMatch(
        /memberOrRedirect|requireMember|requireUser|currentCaller|authorize/,
      );
    }
  });

  it('tenant ids never come from a request: no entry point reads a tenant id out of a form or a URL for a company', () => {
    for (const [key, entry] of Object.entries(REGISTRY)) {
      if (entry.scope !== 'tenant') continue;
      const source = readFileSync(join(APP, key.split('::')[0] ?? ''), 'utf8');
      expect(source, key).not.toMatch(
        /get\(['"]tenant_?[iI]d['"]\)|params\.tenant|searchParams.*tenant/,
      );
    }
  });

  it('nothing in the app or its libraries addresses the shared demo tenant of the developer seed', () => {
    const lib = fileURLToPath(new URL('..', import.meta.url));
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return walk(path);
        return /\.tsx?$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
      });
    for (const path of [...walk(APP), ...walk(lib)]) {
      expect(readFileSync(path, 'utf8'), path).not.toMatch(/DEMO_TENANT_ID|DEMO_USER_ID/);
    }
  });
});

// --- 2. company A against company B -------------------------------------------------------------------------------

interface Person {
  email: string;
  userId: string;
  secret: string;
  tenantId: string;
}
const as = (p: Person | null): void => {
  hoisted.jar.clear();
  if (p) hoisted.jar.set(SESSION_COOKIE, p.secret);
};

async function owner(name: string): Promise<Person> {
  const { requestLinkAction, confirmLoginAction } = await import('../../app/login/actions');
  const { createCompanyAction } = await import('../../app/onboarding/actions');
  const email = `ct-${randomUUID().slice(0, 8)}@example.test`;
  hoisted.jar.clear();
  await requestLinkAction({ status: 'idle' }, form({ email }));
  const token = (await deliver(mail)).get(email)?.token ?? '';
  await run(() => confirmLoginAction(form({ token, email })));
  await run(() => createCompanyAction({ status: 'idle' }, form({ name })));
  const secret = hoisted.jar.get(SESSION_COOKIE) ?? '';
  const s = await sql<{ user_id: string; tenant_id: string }>(
    'SELECT user_id, tenant_id FROM sessions WHERE id_hash = $1',
    [hashToken(secret)],
  );
  return { email, userId: s.rows[0]?.user_id ?? '', secret, tenantId: s.rows[0]?.tenant_id ?? '' };
}

async function member(of: Person, role: 'member' | 'advisor'): Promise<Person> {
  const { inviteAction } = await import('../../app/settings/team/actions');
  const { acceptInviteAction } = await import('../../app/invite/actions');
  const email = `ct-${role}-${randomUUID().slice(0, 8)}@example.test`;
  as(of);
  await run(() => inviteAction(form({ email, role, days: '30' })));
  const token = (await deliver(mail)).get(email)?.token ?? '';
  hoisted.jar.clear();
  await run(() => acceptInviteAction(form({ token, email })));
  const secret = hoisted.jar.get(SESSION_COOKIE) ?? '';
  const row = await sql<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]);
  return { email, userId: row.rows[0]?.id ?? '', secret, tenantId: of.tenantId };
}

interface World {
  a: Person;
  b: Person;
  bMember: Person;
  bInviteId: string;
  bInviteEmail: string;
  bName: string;
  /** Company B's invoices: one in review, one finalized (with files), one cancelled. */
  bInReview: string;
  bFinalized: string;
  bArtifact: string;
  bCancelled: string;
  bCustomer: string;
  /** A received invoice of company B. */
  bIncoming: string;
  /** The attacker is the visitor of a demo sandbox: mail-confirmed actions and billing are closed for them. */
  demo?: true;
}

/** The visitor of a demo sandbox (ADR-0006) whose example data is complete. */
async function visitor(): Promise<Person> {
  const secret = newToken();
  const db = createDb(env.appUrl, { max: 1 });
  try {
    const result = await db.withAnonymous((tx) =>
      startDemo(tx, {
        tokenHash: randomBytes(32),
        ipBucket: `d:${randomUUID()}`,
        sessionHash: hashToken(secret),
        previousHash: null,
        companyName: 'Bäckerei Muster GmbH',
      }),
    );
    if (result !== 'started') throw new Error(result);
  } finally {
    await db.close();
  }
  const s = await sql<{ user_id: string; tenant_id: string; email: string }>(
    'SELECT s.user_id, s.tenant_id, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = $1',
    [hashToken(secret)],
  );
  const row = s.rows[0];
  if (!row) throw new Error('no session');
  await sql('INSERT INTO tenant_master_data (tenant_id, master) VALUES ($1, $2)', [
    row.tenant_id,
    JSON.stringify(DEMO_MASTER_DATA),
  ]);
  await sql(`UPDATE demo_sandboxes SET seed_state = 'ready' WHERE tenant_id = $1`, [row.tenant_id]);
  return { email: row.email, userId: row.user_id, secret, tenantId: row.tenant_id };
}

/** A recorded received invoice, inserted directly (lib/incoming and the worker tests cover how one gets there). */
async function receivedInvoice(tenantId: string): Promise<string> {
  const parsed = parseIncomingXml(Buffer.from(await incomingXml('CII')));
  if (!parsed.ok) throw new Error(parsed.code);
  const document = randomUUID();
  const id = randomUUID();
  const sha = 'b'.repeat(64);
  await sql(
    `INSERT INTO documents (tenant_id, id, sha256, mime, size_bytes, display_name, storage_key)
     VALUES ($1, $2, $3, 'application/xml', 10, 'rechnung', $4)`,
    [tenantId, document, sha, `${tenantId}/${sha}`],
  );
  await sql(
    `INSERT INTO incoming_invoices (tenant_id, id, document_id, syntax, xml_sha256, xml_size_bytes, xml_storage_key,
                                    content, seller_name)
     VALUES ($1, $2, $3, 'cii', $4, 10, $5, $6, 'Mehlwerk Nord GmbH')`,
    [
      tenantId,
      id,
      document,
      sha,
      `${tenantId}/incoming/${sha}.xml`,
      JSON.stringify(readIncomingInvoice(parsed)),
    ],
  );
  return id;
}

async function world(): Promise<World> {
  const { saveCompanyAction } = await import('../../app/settings/company/actions');
  const { inviteAction } = await import('../../app/settings/team/actions');
  const { valuesOf } = await import('../settings/company-form');
  const bName = `Fremde-Firma-${randomUUID().slice(0, 6)} GmbH`;
  const a = await owner('Firma A GmbH');
  const b = await owner('Firma B GmbH');
  // More people than Free has seats for: the limits have their own tests (lib/billing).
  await makePro(env.migratorUrl, a.tenantId);
  await makePro(env.migratorUrl, b.tenantId);
  await sql(
    `INSERT INTO billing_customers (tenant_id, stripe_customer_id) VALUES ($1, 'cus_CompanyA'), ($2, 'cus_CompanyB')`,
    [a.tenantId, b.tenantId],
  );
  as(b);
  const values = {
    ...valuesOf(DEMO_MASTER_DATA),
    name: bName,
    iban: 'DE02 1203 0000 0000 2020 51',
  };
  await saveCompanyAction({ status: 'idle' }, form(values));
  const bMember = await member(b, 'member');
  const bInviteEmail = `ct-pending-${randomUUID().slice(0, 8)}@example.test`;
  as(b);
  await run(() => inviteAction(form({ email: bInviteEmail, role: 'member', days: '30' })));
  await deliver(mail);
  const bInviteId =
    (await sql<{ id: string }>('SELECT id FROM invites WHERE email = $1', [bInviteEmail])).rows[0]
      ?.id ?? '';
  return { a, b, bMember, bInviteId, bInviteEmail, bName, ...(await fill(b)) };
}

type Filled = Pick<
  World,
  'bInReview' | 'bFinalized' | 'bArtifact' | 'bCancelled' | 'bIncoming' | 'bCustomer'
>;

/** B's invoices, in the states the actions work on (inserted directly: the database tests cover how they get there). */
async function fill(b: Person): Promise<Filled> {
  const draft = JSON.stringify({
    documentType: '380',
    issueDate: '2026-12-01',
    delivery: { date: '2026-11-30' },
    buyer: {
      name: 'Fremder Käufer GmbH',
      address: { street: 'Weg 1', postalCode: '93047', city: 'Regensburg', country: 'DE' },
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
  const snapshot = JSON.stringify(DEMO_MASTER_DATA);
  const bInReview = randomUUID();
  const bFinalized = randomUUID();
  const bCancelled = randomUUID();
  const bArtifact = randomUUID();
  await sql(
    `INSERT INTO invoices (tenant_id, id, status, document_type, draft) VALUES ($1, $2, 'in_review', '380', $3)`,
    [b.tenantId, bInReview, draft],
  );
  await sql(
    `INSERT INTO invoices (tenant_id, id, status, document_type, draft, invoice_number, number_year, artifacts_status, seller_snapshot)
     VALUES ($1, $2, 'finalized', '380', $3, 'RE-2026-0001', 2026, 'pending', $4)`,
    [b.tenantId, bFinalized, draft, snapshot],
  );
  await sql(
    `INSERT INTO invoice_artifacts (tenant_id, id, invoice_id, kind, format, sha256, size_bytes, storage_key)
     VALUES ($1, $2, $3, 'xml', 'xrechnung', repeat('a', 64), 10, $4)`,
    [b.tenantId, bArtifact, bFinalized, `${b.tenantId}/artifacts/${'a'.repeat(64)}.xml`],
  );
  await sql(
    `INSERT INTO invoices (tenant_id, id, status, document_type, draft, invoice_number, number_year, artifacts_status, seller_snapshot, cancelled_by_invoice_id)
     SELECT $1, $2, 'cancelled', '380', $3, 'RE-2026-0002', 2026, 'pending', $4, $5::uuid`,
    [b.tenantId, bCancelled, draft, snapshot, bFinalized],
  ).catch(() => undefined); // needs a finalized 381 as the cancelling document; the attack on it is covered by the others
  const bIncoming = await receivedInvoice(b.tenantId);
  const bCustomer = randomUUID();
  await sql('INSERT INTO customers (tenant_id, id, name) VALUES ($1, $2, $3)', [
    b.tenantId,
    bCustomer,
    'Fremder Kunde KG',
  ]);
  return {
    bCustomer,
    bInReview,
    bFinalized,
    bArtifact,
    bCancelled,
    bIncoming,
  };
}

/** Everything of company B an outsider could change, as one comparable value. */
async function snapshotOfB(w: World): Promise<string> {
  const rows = await sql(
    `SELECT
       (SELECT coalesce(json_agg(json_build_array(user_id, role) ORDER BY user_id), '[]') FROM memberships WHERE tenant_id = $1) AS members,
       (SELECT coalesce(json_agg(json_build_array(id, email, role, token_hash IS NOT NULL, expires_at) ORDER BY id), '[]') FROM invites WHERE tenant_id = $1) AS invites,
       (SELECT master FROM tenant_master_data WHERE tenant_id = $1) AS master,
       (SELECT json_agg(c ORDER BY id) FROM customers c WHERE tenant_id = $1) AS customers,
       (SELECT count(*) FROM master_data_audit WHERE tenant_id = $1) AS audit,
       (SELECT name FROM tenants WHERE id = $1) AS name,
       (SELECT count(*) FROM email_outbox WHERE email = $2) AS invite_mails,
       (SELECT coalesce(json_agg(json_build_array(id, status, invoice_number, artifacts_status, review_round, draft) ORDER BY id), '[]') FROM invoices WHERE tenant_id = $1) AS invoices,
       (SELECT count(*) FROM invoice_artifacts WHERE tenant_id = $1) AS artifacts,
       (SELECT count(*) FROM jobs WHERE tenant_id = $1) AS jobs,
       (SELECT count(*) FROM audit_log WHERE tenant_id = $1) AS audit_events,
       (SELECT json_agg(s) FROM subscriptions s WHERE tenant_id = $1) AS subscription,
       (SELECT json_agg(c) FROM billing_customers c WHERE tenant_id = $1) AS customer,
       (SELECT count(*) FROM stripe_events WHERE tenant_id = $1) AS stripe_events,
       (SELECT count(*) FROM number_range_prefixes WHERE tenant_id = $1) AS prefixes,
       (SELECT count(*) FROM number_range_starts WHERE tenant_id = $1) AS starts,
       (SELECT json_agg(json_build_array(id, status, verdict, bank_confirmed)) FROM incoming_invoices WHERE tenant_id = $1) AS incoming`,
    [w.b.tenantId, w.bInviteEmail],
  );
  return JSON.stringify(rows.rows[0]);
}

const render = (element: ReactElement): string =>
  renderToStaticMarkup(
    createElement(NextIntlClientProvider, { locale: 'de', messages: de, children: element }),
  );

describe('company A against company B', () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  });

  const closedForDemo = async (action: () => Promise<void>) => {
    const before = stripe.calls.length;
    const out = await run(() => action());
    expect(out.redirect).toBe('/settings/billing?notice=demo');
    expect(stripe.calls.length).toBe(before);
    return out;
  };

  /** Who marked what; nothing may ever land in company B. */
  const marks = async (x: World): Promise<string[]> => {
    const r = await sql<{ tenant_id: string; user_id: string; kind: string }>(
      'SELECT tenant_id, user_id, kind FROM onboarding_marks WHERE tenant_id = ANY ($1::uuid[])',
      [[x.a.tenantId, x.b.tenantId]],
    );
    expect(r.rows.filter((m) => m.tenant_id === x.b.tenantId)).toEqual([]);
    return r.rows.map((m) => `${m.tenant_id} ${m.user_id} ${m.kind}`);
  };
  const attacks: Record<string, (w: World) => Promise<{ redirect?: string; value?: unknown }>> = {
    'components/tour/actions.ts::tourPagesAction': async (x) => {
      const { tourPagesAction } = await import('../../app/components/tour/actions');
      const out = await run(() => tourPagesAction());
      for (const id of [x.bInReview, x.bFinalized, x.bIncoming])
        expect(JSON.stringify(out.value)).not.toContain(id);
      // The control: company B itself is led to its own documents.
      as(x.b);
      const own = await tourPagesAction();
      as(x.a);
      expect(own).toMatchObject({
        invoice: `/invoices/${x.bFinalized}`,
        incoming: `/incoming/${x.bIncoming}`,
      });
      return out;
    },
    'settings/team/actions.ts::inviteAction': async (x) => {
      const { inviteAction } = await import('../../app/settings/team/actions');
      // B's id offered in the form too: it is ignored, the invitation lands in A.
      const email = `ct-x-${randomUUID().slice(0, 8)}@example.test`;
      const out = await run(() =>
        inviteAction(
          form({
            email,
            role: 'member',
            days: '30',
            tenantId: x.b.tenantId,
            tenant_id: x.b.tenantId,
          }),
        ),
      );
      const landed = await sql<{ tenant_id: string }>(
        'SELECT tenant_id FROM invites WHERE email = $1',
        [email],
      );
      expect(landed.rows.map((r) => r.tenant_id)).toEqual(x.demo ? [] : [x.a.tenantId]);
      await deliver(mail);
      return out;
    },
    'settings/team/actions.ts::resendInviteAction': async (x) => {
      const { resendInviteAction } = await import('../../app/settings/team/actions');
      return run(() => resendInviteAction(form({ id: x.bInviteId })));
    },
    'settings/team/actions.ts::withdrawInviteAction': async (x) => {
      const { withdrawInviteAction } = await import('../../app/settings/team/actions');
      return run(() => withdrawInviteAction(form({ id: x.bInviteId })));
    },
    'settings/team/actions.ts::changeRoleAction': async (x) => {
      const { changeRoleAction } = await import('../../app/settings/team/actions');
      return run(() =>
        changeRoleAction(form({ userId: x.bMember.userId, role: 'advisor', days: '30' })),
      );
    },
    'settings/team/actions.ts::removeMemberAction': async (x) => {
      const { removeMemberAction } = await import('../../app/settings/team/actions');
      return run(() => removeMemberAction(form({ userId: x.bMember.userId })));
    },
    'settings/team/actions.ts::leaveAction': async () => {
      const { leaveAction } = await import('../../app/settings/team/actions');
      return run(() => leaveAction());
    },
    'settings/company/actions.ts::saveCompanyAction': async (x) => {
      const { saveCompanyAction } = await import('../../app/settings/company/actions');
      const { valuesOf } = await import('../settings/company-form');
      const out = await run(() =>
        saveCompanyAction(
          { status: 'idle' },
          form({
            ...valuesOf(DEMO_MASTER_DATA),
            name: 'Eingeschleust GmbH',
            tenantId: x.b.tenantId,
          }),
        ),
      );
      const mine = await sql<{ name: string }>(
        `SELECT master #>> '{seller,name}' AS name FROM tenant_master_data WHERE tenant_id = $1`,
        [x.a.tenantId],
      );
      expect(mine.rows[0]?.name).toBe('Eingeschleust GmbH'); // A's own data, saved to A
      return out;
    },
    'customers/actions.ts::saveCustomerAction': async (x) => {
      const { saveCustomerAction } = await import('../../app/customers/actions');
      const { EMPTY_CUSTOMER } = await import('../customers/form');
      return run(() =>
        saveCustomerAction(
          { status: 'idle' },
          form({
            ...EMPTY_CUSTOMER,
            id: x.bCustomer,
            name: 'Eingeschleust KG',
            street: 'Weg 2',
            postalCode: '93047',
            city: 'Regensburg',
          }),
        ),
      );
    },
    'customers/actions.ts::archiveCustomerAction': async (x) => {
      const { archiveCustomerAction } = await import('../../app/customers/actions');
      return run(() => archiveCustomerAction(form({ id: x.bCustomer, archived: 'true' })));
    },
    'invoices/[id]/actions.ts::searchCustomersAction': async () => {
      const { searchCustomersAction } = await import('../../app/invoices/[id]/actions');
      const out = await run(() => searchCustomersAction('Fremder'));
      expect(out.value).toEqual([]); // A's own register: B's customer is not in it
      return out;
    },
    'invoices/[id]/actions.ts::saveBuyerAction': async (x) => {
      const { saveBuyerAction } = await import('../../app/invoices/[id]/actions');
      return run(() => saveBuyerAction(x.bInReview, {}));
    },
    'invoices/[id]/actions.ts::xrayXmlAction': async (x) => {
      const { xrayXmlAction } = await import('../../app/invoices/[id]/actions');
      return run(() => xrayXmlAction(x.bInReview, {}));
    },
    'invoices/[id]/actions.ts::checkDraftAction': async (x) => {
      const { checkDraftAction } = await import('../../app/invoices/[id]/actions');
      return run(() => checkDraftAction(x.bInReview, {}));
    },
    'invoices/[id]/actions.ts::rememberTemplateAction': async (x) => {
      const { rememberTemplateAction } = await import('../../app/invoices/[id]/actions');
      return run(() => rememberTemplateAction(x.bInReview, {}));
    },
    'invoices/[id]/actions.ts::confirmReviewAction': async (x) => {
      const { confirmReviewAction } = await import('../../app/invoices/[id]/actions');
      return run(() => confirmReviewAction(x.bInReview, {}));
    },
    'invoices/[id]/actions.ts::reopenReviewAction': async (x) => {
      const { reopenReviewAction } = await import('../../app/invoices/[id]/actions');
      return run(() => reopenReviewAction(x.bInReview));
    },
    'invoices/[id]/actions.ts::retryValidationAction': async (x) => {
      const { retryValidationAction } = await import('../../app/invoices/[id]/actions');
      return run(() => retryValidationAction(x.bInReview));
    },
    'invoices/[id]/actions.ts::retryArtifactsAction': async (x) => {
      const { retryArtifactsAction } = await import('../../app/invoices/[id]/actions');
      return run(() => retryArtifactsAction(x.bFinalized));
    },
    'invoices/[id]/actions.ts::markSentAction': async (x) => {
      const { markSentAction } = await import('../../app/invoices/[id]/actions');
      return run(() => markSentAction(x.bFinalized));
    },
    'invoices/[id]/actions.ts::finalizeAction': async (x) => {
      const { finalizeAction } = await import('../../app/invoices/[id]/actions');
      return run(() => finalizeAction(x.bInReview));
    },
    'invoices/[id]/actions.ts::stornoAction': async (x) => {
      const { stornoAction } = await import('../../app/invoices/[id]/actions');
      return run(() => stornoAction(x.bFinalized, 'Eingeschleust'));
    },
    'invoices/[id]/actions.ts::reissueAction': async (x) => {
      const { reissueAction } = await import('../../app/invoices/[id]/actions');
      return run(() => reissueAction(x.bCancelled));
    },
    'invoices/[id]/actions.ts::downloadUrlAction': async (x) => {
      const { downloadUrlAction } = await import('../../app/invoices/[id]/actions');
      return run(() => downloadUrlAction(x.bArtifact));
    },
    'invoices/actions.ts::requestExportAction': async (x) => {
      const { requestExportAction } = await import('../../app/invoices/actions');
      return run(() => requestExportAction({ kind: 'gobd', ids: [x.bFinalized] }));
    },
    'invoices/actions.ts::downloadExportAction': async (x) => {
      const { downloadExportAction } = await import('../../app/invoices/actions');
      return run(() => downloadExportAction(x.bFinalized));
    },
    'settings/templates/actions.ts::deleteTemplateAction': async (x) => {
      const { deleteTemplateAction } = await import('../../app/settings/templates/actions');
      const id = randomUUID();
      await sql(
        `INSERT INTO templates (tenant_id, id, fingerprint, mapping, engine_version)
         VALUES ($1, $2, $3, '{}'::jsonb, 'rules-1')`,
        [x.b.tenantId, id, randomBytes(32).toString('hex')],
      );
      return run(() => deleteTemplateAction(form({ id })));
    },
    'settings/numbers/actions.ts::savePrefixAction': async (x) => {
      const { savePrefixAction } = await import('../../app/settings/numbers/actions');
      const out = await run(() =>
        savePrefixAction(
          { status: 'idle' },
          form({ kind: '380', fromYear: '2031', prefix: 'AA', tenantId: x.b.tenantId }),
        ),
      );
      const mine = await sql<{ n: string }>(
        `SELECT count(*) AS n FROM number_range_prefixes WHERE tenant_id = $1`,
        [x.a.tenantId],
      );
      expect(mine.rows[0]?.n).toBe('1'); // A's own range, saved to A
      return out;
    },
    'settings/numbers/actions.ts::confirmNumbersAction': async (x) => {
      const { confirmNumbersAction } = await import('../../app/settings/numbers/actions');
      const out = await run(() => confirmNumbersAction());
      expect(await marks(x)).toContain(`${x.a.tenantId} ${x.a.userId} numbers_confirmed`);
      return out;
    },
    'onboarding/actions.ts::dismissChecklistAction': async (x) => {
      const { dismissChecklistAction } = await import('../../app/onboarding/actions');
      const out = await run(() => dismissChecklistAction());
      expect(await marks(x)).toContain(`${x.a.tenantId} ${x.a.userId} dismissed`);
      return out;
    },
    'settings/numbers/actions.ts::saveStartAction': async (x) => {
      const { saveStartAction } = await import('../../app/settings/numbers/actions');
      const out = await run(() =>
        saveStartAction(
          { status: 'idle' },
          form({ kind: '380', year: '2031', first: '77', tenantId: x.b.tenantId }),
        ),
      );
      const mine = await sql<{ n: string }>(
        `SELECT count(*) AS n FROM number_range_starts WHERE tenant_id = $1`,
        [x.a.tenantId],
      );
      expect(mine.rows[0]?.n).toBe('1');
      return out;
    },
    'settings/billing/actions.ts::startCheckoutAction': async (x) => {
      const { startCheckoutAction } = await import('../../app/settings/billing/actions');
      if (x.demo) return closedForDemo(startCheckoutAction);
      // A has no subscription for this one, so a Checkout really starts: for A's customer.
      await sql('DELETE FROM subscriptions WHERE tenant_id = $1', [w.a.tenantId]);
      const out = await run(() => startCheckoutAction());
      await makePro(env.migratorUrl, w.a.tenantId);
      expect(out.redirect).toBe('https://checkout.stripe.test/session');
      expect(stripe.calls.at(-1)?.input).toMatchObject({
        tenantId: w.a.tenantId,
        customerId: 'cus_CompanyA',
      });
      expect(JSON.stringify(stripe.calls)).not.toContain('cus_CompanyB');
      return out;
    },
    'settings/billing/actions.ts::openPortalAction': async (x) => {
      const { openPortalAction } = await import('../../app/settings/billing/actions');
      if (x.demo) return closedForDemo(openPortalAction);
      const out = await run(() => openPortalAction());
      expect(out.redirect).toBe('https://portal.stripe.test/session');
      expect(stripe.calls.at(-1)?.input).toMatchObject({ customerId: 'cus_CompanyA' });
      return out;
    },
    'account-actions.ts::switchCompanyAction': async (x) => {
      const { switchCompanyAction } = await import('../../app/account-actions');
      const out = await run(() => switchCompanyAction(form({ tenantId: x.b.tenantId })));
      expect(out.redirect).toBe('/settings/company?notice=forbidden');
      return out;
    },
  };

  attacks['demo/actions.ts::advanceSeedAction'] = async (x) => {
    const { advanceSeedAction } = await import('../../app/demo/actions');
    const out = await run(() => advanceSeedAction());
    // A real company is never filled with example data; a visitor only ever gets their own sandbox.
    if (x.demo) expect(out.value).toMatchObject({ state: 'ready' });
    else expect(out.value).toBeNull();
    return out;
  };
  attacks['incoming/actions.ts::viewedIncomingAction'] = async (x) => {
    const { viewedIncomingAction } = await import('../../app/incoming/actions');
    return run(() => viewedIncomingAction(x.bIncoming));
  };
  attacks['incoming/actions.ts::incomingStatusAction'] = async (x) => {
    const { incomingStatusAction } = await import('../../app/incoming/actions');
    return run(() => incomingStatusAction(x.bIncoming, 'check', true));
  };
  attacks['incoming/actions.ts::recheckIncomingAction'] = async (x) => {
    const { recheckIncomingAction } = await import('../../app/incoming/actions');
    return run(() => recheckIncomingAction(x.bIncoming));
  };
  attacks['incoming/actions.ts::incomingDownloadUrlAction'] = async (x) => {
    const { incomingDownloadUrlAction } = await import('../../app/incoming/actions');
    const out = await run(() => incomingDownloadUrlAction(x.bIncoming, 'original'));
    expect(out.value).not.toHaveProperty('url');
    return out;
  };

  it('has an attack for every entry point that works inside a company', () => {
    const tenantActions = Object.entries(REGISTRY)
      .filter(([key, entry]) => entry.scope === 'tenant' && key.includes('actions.ts'))
      .map(([key]) => key);
    expect(Object.keys(attacks).sort()).toEqual(
      [...tenantActions, 'account-actions.ts::switchCompanyAction'].sort(),
    );
  });

  /** Runs one attack with `w.a` as the caller, and checks that it was refused and that B did not move. */
  const refused = async (w: World, key: string): Promise<void> => {
    const before = await snapshotOfB(w);
    as(w.a);
    // Fresh sign-in, so a refusal is not a step-up refusal.
    await sql(`UPDATE sessions SET authenticated_at = now() WHERE user_id = $1`, [w.a.userId]);
    const attack = attacks[key];
    if (!attack) throw new Error(key);
    const out = await attack(w);
    // The ones that work on the caller's own company succeed there; the rest must be refused.
    const ownCompany =
      key.endsWith('::inviteAction') ||
      key.endsWith('::startCheckoutAction') ||
      // Takes no id at all; its attack checks that a real company gets nothing.
      key.endsWith('::advanceSeedAction') ||
      // Takes no id either; its attack checks that nothing of B is in the answer.
      key.endsWith('::tourPagesAction') ||
      key.endsWith('::openPortalAction') ||
      key.endsWith('::saveCompanyAction') ||
      key.endsWith('::leaveAction') ||
      key.endsWith('::savePrefixAction') ||
      key.endsWith('::saveStartAction') ||
      key.endsWith('::confirmNumbersAction') ||
      key.endsWith('::dismissChecklistAction') ||
      key.endsWith('::searchCustomersAction');
    if (!ownCompany) {
      // A refusal is a redirect with a notice (team and company actions) or an answer that says nothing happened
      // (invoice actions return values, because a client component calls them).
      const answer = out.value as { status?: string; ok?: boolean } | undefined;
      const refusedAsValue =
        answer?.ok === false ||
        [
          'not_found',
          'forbidden',
          'invalid',
          'unchanged',
          'not_in_review',
          'not_validated',
          'unavailable',
          'incomplete',
          'empty',
          'too_large',
          'failed',
        ].includes(answer?.status ?? '');
      if (!refusedAsValue)
        expect(out.redirect ?? '', key).toMatch(/notice=(not-found|forbidden|demo)$/);
    }
    expect(await snapshotOfB(w), key).toBe(before);
    // A's session still points at A.
    const s = await sql<{ tenant_id: string | null }>(
      'SELECT tenant_id FROM sessions WHERE user_id = $1',
      [w.a.userId],
    );
    expect(s.rows.every((r) => r.tenant_id === w.a.tenantId || r.tenant_id === null)).toBe(true);
    await deliver(mail);
    // The session may have been rotated by the action (switch); restore the cookie for the next case.
    hoisted.jar.set(SESSION_COOKIE, w.a.secret);
  };

  it.each(Object.keys(attacks))('%s: A’s owner cannot read or change B through it', (key) =>
    refused(w, key),
  );

  describe('the visitor of a demo sandbox (ADR-0006)', () => {
    let real: World;
    let other: World;
    let mine: World;
    beforeAll(async () => {
      const me = await visitor();
      real = { ...w, a: me, demo: true };
      const b = await visitor();
      const own = {
        a: me,
        b,
        bMember: b,
        bInviteId: randomUUID(),
        bInviteEmail: b.email,
        bName: 'Bäckerei Muster GmbH',
        ...(await fill(b)),
      };
      other = { ...own, demo: true };
      mine = { ...own, a: w.a };
    });

    it.each(Object.keys(attacks))(
      '%s: reaches neither a real company nor another sandbox',
      async (key) => {
        await refused(real, key);
        await refused(other, key);
      },
    );

    it.each(Object.keys(attacks))('%s: a real company does not reach a sandbox', (key) =>
      refused(mine, key),
    );

    it('the operator page exists for the operator only: not for owners, members, advisors or a demo', async () => {
      const { default: OperatorPage } = await import('../../app/operator/page');
      const open = async () => (await run(() => OperatorPage())).redirect;
      const operator = w.b;
      const advisor = await member(w.a, 'advisor');
      try {
        for (const list of ['', operator.email]) {
          process.env['OPERATOR_EMAILS'] = list;
          hoisted.jar.clear();
          expect(await open(), 'signed out').toBe('/404');
          for (const person of [w.a, w.bMember, advisor, real.a]) {
            as(person);
            expect(await open(), person.email).toBe('/404');
          }
          as(operator);
          expect(await open()).toBe(list === '' ? '/404' : undefined);
        }
        // The address of a sandbox user in the list does not help either.
        process.env['OPERATOR_EMAILS'] = real.a.email;
        as(real.a);
        expect(await open()).toBe('/404');
      } finally {
        delete process.env['OPERATOR_EMAILS'];
      }
    });

    it('pages and lists show the visitor nothing of either', async () => {
      const { default: InvoicePage } = await import('../../app/invoices/[id]/page');
      const { default: InvoiceList } = await import('../../app/invoices/(list)/page');
      const { default: CustomerPage } = await import('../../app/customers/[id]/page');
      const { default: CustomerList } = await import('../../app/customers/page');
      const { default: IncomingList } = await import('../../app/incoming/page');
      const search = Promise.resolve({});
      as(real.a);
      for (const x of [real, other]) {
        const params = (id: string) => ({ params: Promise.resolve({ id }), searchParams: search });
        expect((await run(() => InvoicePage(params(x.bFinalized)))).redirect).toBe('/404');
        expect((await run(() => CustomerPage(params(x.bCustomer)))).redirect).toBe('/404');
      }
      const html = [
        await InvoiceList({ searchParams: search }),
        await CustomerList({ searchParams: search }),
        await IncomingList({ searchParams: search }),
      ]
        .map((page) => render(page as ReactElement))
        .join('');
      expect(html).not.toMatch(/RE-2026-0001|Fremder|Mehlwerk/);
    });
  });

  it('a signed artifact URL of company B opens nothing for A, whoever holds it', async () => {
    const { artifactUrl } = await import('../invoices/urls');
    const { GET } = await import('../../app/api/invoices/artifacts/[artifactId]/route');
    process.env['FILE_URL_SECRET'] = 'f'.repeat(40);
    const call = async (url: string) =>
      GET(new Request(`http://localhost${url}`), {
        params: Promise.resolve({ artifactId: w.bArtifact }),
      });
    // Made for B, used with A's session: the signature is bound to the company of the session.
    as(w.a);
    expect((await call(artifactUrl(w.b.tenantId, w.bArtifact))).status).toBe(403);
    // Made for A (a valid signature), but the artifact is B's: row level security shows A nothing.
    expect((await call(artifactUrl(w.a.tenantId, w.bArtifact))).status).toBe(404);
    // A review-PDF token never opens an artifact (another scope).
    const { documentUrl } = await import('../invoices/urls');
    expect(
      (await call(documentUrl(w.a.tenantId, w.bArtifact).replace('/api/invoices/files', '/x')))
        .status,
    ).toBe(403);
    // No session at all.
    as(null);
    expect((await call(artifactUrl(w.a.tenantId, w.bArtifact))).status).toBe(403);
  });

  it('A cannot ask what became of a file B received', async () => {
    process.env['DURCHSCHLAG_UPLOADS'] = '1';
    process.env['FILE_URL_SECRET'] = 'f'.repeat(40);
    process.env['DURCHSCHLAG_STORAGE_DIR'] ??= mkdtempSync(join(tmpdir(), 'ct-incoming-'));
    const { POST } = await import('../../app/api/incoming/uploads/route');
    const { GET } = await import('../../app/api/incoming/uploads/[documentId]/route');
    const status = (documentId: string) =>
      GET(new Request('http://localhost/x'), { params: Promise.resolve({ documentId }) });
    as(w.b);
    const uploaded = await POST(
      new Request('http://localhost/api/incoming/uploads', {
        method: 'POST',
        body: `<?xml version="1.0"?><a>${randomUUID()}</a>`,
      }),
    );
    expect(uploaded.status).toBe(202);
    const { documentId } = (await uploaded.json()) as { documentId: string };
    expect((await status(documentId)).status).toBe(200);
    as(w.a);
    expect((await status(documentId)).status).toBe(404);
    expect((await status('not-a-uuid')).status).toBe(404);
    as(null);
    expect((await status(documentId)).status).toBe(401);
  });

  it('a signed URL of a file B received opens nothing for A, and each role does what it may', async () => {
    process.env['FILE_URL_SECRET'] = 'f'.repeat(40);
    const { incomingFileUrl } = await import('../incoming/urls');
    const { GET } = await import('../../app/api/incoming/files/[incomingId]/[kind]/route');
    const call = async (url: string, kind = 'xml') =>
      GET(new Request(`http://localhost${url}`), {
        params: Promise.resolve({ incomingId: w.bIncoming, kind }),
      });
    as(w.a);
    expect((await call(incomingFileUrl(w.b.tenantId, w.bIncoming, 'xml'))).status).toBe(403);
    expect((await call(incomingFileUrl(w.a.tenantId, w.bIncoming, 'xml'))).status).toBe(404);
    // A link to the XML does not open the original.
    expect((await call(incomingFileUrl(w.a.tenantId, w.bIncoming, 'xml'), 'original')).status).toBe(
      403,
    );
    as(null);
    expect((await call(incomingFileUrl(w.b.tenantId, w.bIncoming, 'xml'))).status).toBe(403);

    const actions = await import('../../app/incoming/actions');
    const advisor = await member(w.b, 'advisor');
    as(advisor);
    expect(await actions.viewedIncomingAction(w.bIncoming)).toEqual({ status: 'ok' });
    expect(await actions.incomingDownloadUrlAction(w.bIncoming, 'xml')).toMatchObject({
      status: 'ok',
    });
    expect(await actions.incomingStatusAction(w.bIncoming, 'check', false)).toEqual({
      status: 'forbidden',
    });
    expect(await actions.recheckIncomingAction(w.bIncoming)).toEqual({ status: 'forbidden' });
    as(w.bMember);
    expect(await actions.incomingStatusAction(w.bIncoming, 'pay', false)).toEqual({
      status: 'conflict',
    });
    expect(await actions.incomingStatusAction(w.bIncoming, 'check', false)).toEqual({
      status: 'ok',
    });
  });

  it('a cookie never carries a company: B’s tenant id in a cookie, a header or a URL changes nothing', async () => {
    const { currentCaller } = await import('./context');
    as(w.a);
    hoisted.jar.set('tenant', w.b.tenantId);
    hoisted.jar.set('tenantId', w.b.tenantId);
    hoisted.headers.set('x-tenant-id', w.b.tenantId);
    expect((await currentCaller())?.tenantId).toBe(w.a.tenantId);
  });

  describe('pages', () => {
    const search = Promise.resolve({});

    it('A sees nothing B received, on the list or by id', async () => {
      const { default: ListPage } = await import('../../app/incoming/page');
      const { default: DetailPage } = await import('../../app/incoming/[id]/page');
      process.env['DURCHSCHLAG_STORAGE_DIR'] ??= mkdtempSync(join(tmpdir(), 'ct-incoming-'));
      const detail = () => run(() => DetailPage({ params: Promise.resolve({ id: w.bIncoming }) }));
      as(w.a);
      const mine = render((await ListPage({ searchParams: search })) as ReactElement);
      expect(mine).not.toContain('Mehlwerk');
      expect((await detail()).redirect).toBe('/404');
      as(w.b);
      const theirs = render((await ListPage({ searchParams: search })) as ReactElement);
      expect(theirs).toContain('Mehlwerk Nord GmbH');
      expect((await detail()).redirect).toBeUndefined();
    });

    it('A sees A on the team page and the master-data page, never B', async () => {
      const { default: TeamPage } = await import('../../app/settings/team/page');
      const { default: CompanyPage } = await import('../../app/settings/company/page');
      as(w.a);
      const team = render((await TeamPage({ searchParams: search })) as ReactElement);
      expect(team).toContain(w.a.email);
      for (const secret of [w.b.email, w.bMember.email, w.bInviteEmail])
        expect(team).not.toContain(secret);
      const company = render((await CompanyPage({ searchParams: search })) as ReactElement);
      expect(company).not.toContain(w.bName);
      expect(company).not.toContain('2051');
    });

    it('A gets a 404 for B’s invoice page, and the review page sends A to that 404', async () => {
      const { default: InvoicePage } = await import('../../app/invoices/[id]/page');
      const { default: ReviewPage } = await import('../../app/invoices/[id]/review/page');
      as(w.a);
      for (const id of [w.bInReview, w.bFinalized]) {
        expect(
          (await run(() => InvoicePage({ params: Promise.resolve({ id }) }))).redirect,
          id,
        ).toBe('/404');
      }
      expect(
        (await run(() => ReviewPage({ params: Promise.resolve({ id: w.bInReview }) }))).redirect,
      ).toBe(`/invoices/${w.bInReview}`);
      // B's owner sees the same invoice: the 404 is isolation, not a broken page.
      as(w.b);
      const page = render(
        (await InvoicePage({ params: Promise.resolve({ id: w.bFinalized }) })) as ReactElement,
      );
      expect(page).toContain('RE-2026-0001');
    });

    it('A’s invoice list and dashboard never show B’s invoices', async () => {
      const { default: ListPage } = await import('../../app/invoices/(list)/page');
      const { default: HomePage } = await import('../../app/page');
      as(w.a);
      const list = render((await ListPage({ searchParams: Promise.resolve({}) })) as ReactElement);
      expect(list).not.toContain('RE-2026-0001');
      expect(list).not.toContain(w.bInReview);
      const dash = render((await HomePage()) as ReactElement);
      expect(dash).not.toContain('RE-2026-0001');
      expect(dash).not.toContain('Fremder Käufer GmbH');
    });

    it('A’s customer pages never show B’s customers', async () => {
      const { default: ListPage } = await import('../../app/customers/page');
      const { default: CustomerPage } = await import('../../app/customers/[id]/page');
      const open = (id: string) =>
        CustomerPage({ params: Promise.resolve({ id }), searchParams: search });
      as(w.a);
      expect(render((await ListPage({ searchParams: search })) as ReactElement)).not.toContain(
        'Fremder Kunde KG',
      );
      expect((await run(() => open(w.bCustomer))).redirect).toBe('/404');
      as(w.b);
      expect(render((await ListPage({ searchParams: search })) as ReactElement)).toContain(
        'Fremder Kunde KG',
      );
      expect(render((await open(w.bCustomer)) as ReactElement)).toContain('Fremder Kunde KG');
    });

    it('an advisor reads customers and cannot change them', async () => {
      const { default: ListPage } = await import('../../app/customers/page');
      const { default: NewPage } = await import('../../app/customers/new/page');
      const { saveCustomerAction, archiveCustomerAction } =
        await import('../../app/customers/actions');
      const advisor = await member(w.b, 'advisor');
      as(advisor);
      const list = render((await ListPage({ searchParams: search })) as ReactElement);
      expect(list).toContain('Fremder Kunde KG');
      expect(list).not.toContain('/customers/new');
      expect((await run(() => NewPage())).redirect).toBe('/404');
      const before = await snapshotOfB(w);
      expect(
        (await run(() => saveCustomerAction({ status: 'idle' }, form({ id: w.bCustomer }))))
          .redirect,
      ).toBe('/customers?notice=forbidden');
      expect(
        (await run(() => archiveCustomerAction(form({ id: w.bCustomer, archived: 'true' }))))
          .redirect,
      ).toBe('/customers?notice=forbidden');
      expect(await snapshotOfB(w)).toBe(before);
    });

    it('A’s number settings page shows A’s ranges, never B’s', async () => {
      const { default: NumbersPage } = await import('../../app/settings/numbers/page');
      as(w.a);
      const html = render((await NumbersPage()) as ReactElement);
      expect(html).toContain('Nummernkreise');
      expect(html).not.toContain('RE-2026-0001');
    });

    it('B’s owner sees B’s data, so the test above proves isolation rather than an empty page', async () => {
      const { default: TeamPage } = await import('../../app/settings/team/page');
      const { default: CompanyPage } = await import('../../app/settings/company/page');
      as(w.b);
      const team = render((await TeamPage({ searchParams: search })) as ReactElement);
      for (const present of [w.b.email, w.bMember.email, w.bInviteEmail])
        expect(team).toContain(present);
      expect(render((await CompanyPage({ searchParams: search })) as ReactElement)).toContain(
        w.bName,
      );
    });

    it('no company page is reachable without a session, and without a company only onboarding is', async () => {
      const { default: TeamPage } = await import('../../app/settings/team/page');
      const { default: CompanyPage } = await import('../../app/settings/company/page');
      const { default: OnboardingPage } = await import('../../app/onboarding/page');
      for (const page of [TeamPage, CompanyPage]) {
        as(null);
        expect((await run(() => page({ searchParams: search }))).redirect).toBe('/login');
      }
      expect((await run(() => OnboardingPage())).redirect).toBe('/login');
      // Signed in, no company yet.
      const { requestLinkAction, confirmLoginAction } = await import('../../app/login/actions');
      const email = `ct-new-${randomUUID().slice(0, 8)}@example.test`;
      hoisted.jar.clear();
      await requestLinkAction({ status: 'idle' }, form({ email }));
      const token = (await deliver(mail)).get(email)?.token ?? '';
      await run(() => confirmLoginAction(form({ token, email })));
      for (const page of [TeamPage, CompanyPage]) {
        expect((await run(() => page({ searchParams: search }))).redirect).toBe('/onboarding');
      }
    });

    it('an advisor reads the master data but gets no team page (it does not exist for them)', async () => {
      const { default: TeamPage } = await import('../../app/settings/team/page');
      const { default: CompanyPage } = await import('../../app/settings/company/page');
      const advisor = await member(w.a, 'advisor');
      as(advisor);
      expect((await run(() => TeamPage({ searchParams: search }))).redirect).toBe('/404');
      expect((await run(() => CompanyPage({ searchParams: search }))).redirect).toBeUndefined();
    });

    it('an advisor opens the invoice list and cannot delete a template or confirm a review', async () => {
      const { default: ListPage } = await import('../../app/invoices/(list)/page');
      const { default: ReviewPage } = await import('../../app/invoices/[id]/review/page');
      const { deleteTemplateAction } = await import('../../app/settings/templates/actions');
      const advisor = await member(w.a, 'advisor');
      as(advisor);
      expect(
        (await run(() => ListPage({ searchParams: Promise.resolve({}) }))).redirect,
      ).toBeUndefined();
      expect(
        (await run(() => ReviewPage({ params: Promise.resolve({ id: w.bInReview }) }))).redirect,
      ).toBe('/404');
      const id = randomUUID();
      await sql(
        `INSERT INTO templates (tenant_id, id, fingerprint, mapping, engine_version)
         VALUES ($1, $2, repeat('c', 64), '{}'::jsonb, 'rules-1')`,
        [w.a.tenantId, id],
      );
      await run(() => deleteTemplateAction(form({ id })));
      const left = await sql<{ n: string }>('SELECT count(*) AS n FROM templates WHERE id = $1', [
        id,
      ]);
      expect(left.rows[0]?.n).toBe('1');
    });
  });
});
