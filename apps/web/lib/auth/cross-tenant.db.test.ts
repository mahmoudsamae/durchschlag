import { randomUUID } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEMO_MASTER_DATA,
  DEMO_TENANT_ID,
  DEMO_USER_ID,
  createMailDb,
  hashToken,
  type MailDb,
} from '@durchschlag/db';
import pg from 'pg';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import de from '../../messages/de.json';
import { stampClientIp } from './client-ip';
import { SESSION_COOKIE } from './config';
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
  mail = createMailDb(env.workerUrl);
});
afterAll(() => mail.close());
let nextIp = Math.floor(Math.random() * 60_000);
beforeEach(() => {
  hoisted.jar.clear();
  const headers: IncomingHttpHeaders = {};
  nextIp += 1;
  const ip = `10.${String((nextIp >> 16) & 255)}.${String((nextIp >> 8) & 255)}.${String(nextIp & 255)}`;
  stampClientIp(headers, ip, { secret: SECRET });
  hoisted.headers.clear();
  for (const [k, v] of Object.entries(headers)) hoisted.headers.set(k, String(v));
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

type Scope = 'public' | 'user' | 'tenant' | 'demo';
interface Entry {
  readonly scope: Scope;
  readonly why: string;
}
const PUBLIC = (why: string): Entry => ({ scope: 'public', why });
const USER = (why: string): Entry => ({ scope: 'user', why });
const TENANT = (why: string): Entry => ({ scope: 'tenant', why });
const DEMO = (why: string): Entry => ({ scope: 'demo', why });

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
  // the public demo: the demo tenant, no session, no real data
  'preferences-actions.ts::setTheme': PUBLIC('a cookie for the look of the page'),
  'preferences-actions.ts::setLocale': PUBLIC('a cookie for the language'),
  'page.tsx::default': PUBLIC('home page'),
  'styleguide/page.tsx::default': PUBLIC('design system page'),
  'demo/review/[id]/page.tsx::default': DEMO('demo cases and uploads of the demo tenant'),
  'demo/review/[id]/actions.ts::xrayXml': DEMO('demo tenant only'),
  'demo/review/[id]/actions.ts::checkDraft': DEMO('demo tenant only'),
  'demo/review/[id]/actions.ts::rememberTemplate': DEMO('demo tenant only'),
  'demo/upload/page.tsx::default': DEMO('upload into the demo tenant'),
  'api/uploads/route.ts::POST': DEMO('upload into the demo tenant'),
  'api/uploads/[documentId]/route.ts::GET': DEMO('status of an upload of the demo tenant'),
  'api/files/[documentId]/route.ts::GET': DEMO('signed URL, bound to a tenant and a document'),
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

  it('keeps the demo entry points away from sessions: they never read the cookie or import the account code', () => {
    for (const [key, entry] of Object.entries(REGISTRY)) {
      if (entry.scope !== 'demo') continue;
      const file = join(APP, key.split('::')[0] ?? '');
      expect(readFileSync(file, 'utf8'), key).not.toMatch(/lib\/auth|SESSION_COOKIE|currentCaller/);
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

  it('the demo helpers always answer with the demo tenant, session or not', async () => {
    const { requestTenant } = await import('../intake/server');
    expect(requestTenant()).toEqual({ tenantId: DEMO_TENANT_ID, userId: DEMO_USER_ID });
    hoisted.jar.set(SESSION_COOKIE, 'x'.repeat(43));
    expect(requestTenant()).toEqual({ tenantId: DEMO_TENANT_ID, userId: DEMO_USER_ID });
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
}

async function world(): Promise<World> {
  const { saveCompanyAction } = await import('../../app/settings/company/actions');
  const { inviteAction } = await import('../../app/settings/team/actions');
  const { valuesOf } = await import('../settings/company-form');
  const bName = `Fremde-Firma-${randomUUID().slice(0, 6)} GmbH`;
  const a = await owner('Firma A GmbH');
  const b = await owner('Firma B GmbH');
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
  return { a, b, bMember, bInviteId, bInviteEmail, bName };
}

/** Everything of company B an outsider could change, as one comparable value. */
async function snapshotOfB(w: World): Promise<string> {
  const rows = await sql(
    `SELECT
       (SELECT coalesce(json_agg(json_build_array(user_id, role) ORDER BY user_id), '[]') FROM memberships WHERE tenant_id = $1) AS members,
       (SELECT coalesce(json_agg(json_build_array(id, email, role, token_hash IS NOT NULL, expires_at) ORDER BY id), '[]') FROM invites WHERE tenant_id = $1) AS invites,
       (SELECT master FROM tenant_master_data WHERE tenant_id = $1) AS master,
       (SELECT count(*) FROM master_data_audit WHERE tenant_id = $1) AS audit,
       (SELECT name FROM tenants WHERE id = $1) AS name,
       (SELECT count(*) FROM email_outbox WHERE email = $2) AS invite_mails`,
    [w.b.tenantId, w.bInviteEmail],
  );
  return JSON.stringify(rows.rows[0]);
}

describe('company A against company B', () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  });

  const attacks: Record<string, (w: World) => Promise<{ redirect?: string; value?: unknown }>> = {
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
      expect(landed.rows.map((r) => r.tenant_id)).toEqual([x.a.tenantId]);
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
    'account-actions.ts::switchCompanyAction': async (x) => {
      const { switchCompanyAction } = await import('../../app/account-actions');
      const out = await run(() => switchCompanyAction(form({ tenantId: x.b.tenantId })));
      expect(out.redirect).toBe('/settings/company?notice=forbidden');
      return out;
    },
  };

  it('has an attack for every entry point that works inside a company', () => {
    const tenantActions = Object.entries(REGISTRY)
      .filter(([key, entry]) => entry.scope === 'tenant' && key.includes('actions.ts'))
      .map(([key]) => key);
    expect(Object.keys(attacks).sort()).toEqual(
      [...tenantActions, 'account-actions.ts::switchCompanyAction'].sort(),
    );
  });

  it.each(Object.keys(attacks))('%s: A’s owner cannot read or change B through it', async (key) => {
    const before = await snapshotOfB(w);
    as(w.a);
    // Fresh sign-in, so a refusal is not a step-up refusal.
    await sql(`UPDATE sessions SET authenticated_at = now() WHERE user_id = $1`, [w.a.userId]);
    const attack = attacks[key];
    if (!attack) throw new Error(key);
    const out = await attack(w);
    // The two that write into the caller's own company succeed there; the rest must be refused.
    const ownCompany =
      key.endsWith('::inviteAction') ||
      key.endsWith('::saveCompanyAction') ||
      key.endsWith('::leaveAction');
    if (!ownCompany) expect(out.redirect ?? '', key).toMatch(/notice=(not-found|forbidden)$/);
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
    const render = (element: ReactElement): string =>
      renderToStaticMarkup(
        createElement(NextIntlClientProvider, { locale: 'de', messages: de, children: element }),
      );
    const search = Promise.resolve({});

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
  });
});
