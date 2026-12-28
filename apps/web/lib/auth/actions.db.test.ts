import { randomUUID } from 'node:crypto';

import {
  DEMO_MASTER_DATA,
  createDb,
  createMailDb,
  hashToken,
  newToken,
  type MailDb,
} from '@durchschlag/db';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import { SESSION_COOKIE } from './config';
import { makePro } from '../billing/test-support/plan';
import { deliver } from './test-support/mail';

// The server actions end to end, against a real PostgreSQL, with the cookie jar and the redirects of Next.js replaced
// by plain objects (ADR-0016): cookie attributes, step-up for every risky action, the role matrix at action level.

const hoisted = vi.hoisted(() => {
  class Redirected extends Error {
    constructor(readonly url: string) {
      super(`redirect ${url}`);
    }
  }
  return {
    Redirected,
    jar: new Map<string, string>(),
    sets: [] as { name: string; value: string; options: Record<string, unknown> }[],
    headers: new Map<string, string>(),
  };
});

vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const value = hoisted.jar.get(name);
        return value === undefined ? undefined : { name, value };
      },
      set: (name: string, value: string, options: Record<string, unknown>) => {
        hoisted.sets.push({ name, value, options });
        if (value === '') hoisted.jar.delete(name);
        else hoisted.jar.set(name, value);
      },
    }),
  headers: () =>
    Promise.resolve({ get: (name: string) => hoisted.headers.get(name.toLowerCase()) ?? null }),
}));
vi.mock('next-intl/server', () => ({ getLocale: () => Promise.resolve('de') }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new hoisted.Redirected(url);
  },
  notFound: () => {
    throw new hoisted.Redirected('/404');
  },
}));

declare module 'vitest' {
  export interface ProvidedContext {
    db: { migratorUrl: string; appUrl: string; workerUrl: string };
  }
}

const env = inject('db');
const SECRET = 'k'.repeat(40);
const db = createDb(env.appUrl);
let mail: MailDb;

beforeAll(() => {
  process.env['DATABASE_URL'] = env.appUrl;
  process.env['RATE_LIMIT_SECRET'] = SECRET;
  process.env['TRUSTED_PROXY'] = 'cf-connecting-ip';
  mail = createMailDb(env.workerUrl);
});
afterAll(async () => {
  await db.close();
  await mail.close();
});
beforeEach(() => {
  hoisted.jar.clear();
  hoisted.sets.length = 0;
  setClient(randomIp());
});

let nextIp = Math.floor(Math.random() * 60_000);
const randomIp = () => {
  nextIp += 1;
  return `10.${String((nextIp >> 16) & 255)}.${String((nextIp >> 8) & 255)}.${String(nextIp & 255)}`;
};
/** The proxy of production sets one header with the client address; TRUSTED_PROXY names it (ADR-0016). */
function setClient(ip: string): void {
  hoisted.headers.clear();
  hoisted.headers.set('cf-connecting-ip', ip);
}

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

/** Runs an action; a redirect becomes a value. */
async function run<T>(fn: () => Promise<T>): Promise<{ redirect?: string; value?: T }> {
  try {
    return { value: await fn() };
  } catch (error) {
    if (error instanceof hoisted.Redirected) return { redirect: error.url };
    throw error;
  }
}

// --- people ----------------------------------------------------------------------------------------------------

interface Person {
  email: string;
  userId: string;
  secret: string;
  tenantId: string | null;
}
const as = (p: Person | null): void => {
  hoisted.jar.clear();
  if (p) hoisted.jar.set(SESSION_COOKIE, p.secret);
};

async function signUp(): Promise<Person> {
  const email = `act-${randomUUID().slice(0, 8)}@example.test`;
  const { requestLinkAction, confirmLoginAction } = await import('../../app/login/actions');
  hoisted.jar.clear();
  expect((await requestLinkAction({ status: 'idle' }, form({ email }))).status).toBe('sent');
  const token = (await deliver(mail)).get(email)?.token ?? '';
  const out = await run(() => confirmLoginAction(form({ token, email })));
  expect(out.redirect).toBe('/onboarding');
  const secret = hoisted.jar.get(SESSION_COOKIE) ?? '';
  const row = await sql<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]);
  return { email, userId: row.rows[0]?.id ?? '', secret, tenantId: null };
}

async function company(name = 'Muster GmbH'): Promise<Person> {
  const p = await signUp();
  const { createCompanyAction } = await import('../../app/onboarding/actions');
  as(p);
  expect((await run(() => createCompanyAction({ status: 'idle' }, form({ name })))).redirect).toBe(
    '/settings/company',
  );
  const secret = hoisted.jar.get(SESSION_COOKIE) ?? '';
  const info = await sql<{ tenant_id: string }>(
    'SELECT tenant_id FROM sessions WHERE id_hash = $1',
    [hashToken(secret)],
  );
  return { ...p, secret, tenantId: info.rows[0]?.tenant_id ?? null };
}

/** A person of the given role in the owner's company, through the invitation flow. */
async function addPerson(owner: Person, role: 'member' | 'advisor' | 'owner'): Promise<Person> {
  const { inviteAction } = await import('../../app/settings/team/actions');
  const { acceptInviteAction } = await import('../../app/invite/actions');
  const email = `${role}-${randomUUID().slice(0, 8)}@example.test`;
  as(owner);
  expect((await run(() => inviteAction(form({ email, role, days: '30' })))).redirect).toBe(
    '/settings/team?notice=invited',
  );
  const token = (await deliver(mail)).get(email)?.token ?? '';
  hoisted.jar.clear();
  expect((await run(() => acceptInviteAction(form({ token, email })))).redirect).toBe(
    '/settings/company',
  );
  const secret = hoisted.jar.get(SESSION_COOKIE) ?? '';
  const row = await sql<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]);
  return { email, userId: row.rows[0]?.id ?? '', secret, tenantId: owner.tenantId };
}

const makeStale = (p: Person) =>
  sql(`UPDATE sessions SET authenticated_at = now() - interval '16 minutes' WHERE user_id = $1`, [
    p.userId,
  ]);
const makeFresh = (p: Person) =>
  sql(`UPDATE sessions SET authenticated_at = now() WHERE user_id = $1`, [p.userId]);
const memberCount = async (tenantId: string | null) =>
  Number(
    (
      await sql<{ n: string }>('SELECT count(*) AS n FROM memberships WHERE tenant_id = $1', [
        tenantId,
      ])
    ).rows[0]?.n,
  );
const stepUpMails = async (email: string) =>
  (
    await sql<{ next_path: string | null }>(
      `SELECT next_path FROM email_outbox WHERE email = $1 AND next_path IS NOT NULL AND sent_at IS NULL`,
      [email],
    )
  ).rows.map((r) => r.next_path);

// --- cookie ----------------------------------------------------------------------------------------------------

describe('the session cookie', () => {
  it('is __Host-, HttpOnly, Secure, SameSite=Lax, Path=/, no Domain, as long as the absolute lifetime', async () => {
    await signUp();
    const cookie = hoisted.sets.at(-1);
    expect(cookie?.name).toBe('__Host-durchschlag_session');
    expect(cookie?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(cookie?.options).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 12 * 60 * 60,
    });
    expect(cookie?.options).not.toHaveProperty('domain');
  });

  it('is replaced by a new id on sign-in, on creating a company, on switching and on accepting an invitation', async () => {
    const owner = await company();
    const ids = new Set<string>([owner.secret]);
    const { switchCompanyAction } = await import('../../app/account-actions');
    const { currentCaller } = await import('./context');
    as(owner);
    await run(() => switchCompanyAction(form({ tenantId: owner.tenantId ?? '' })));
    const switched = hoisted.jar.get(SESSION_COOKIE) ?? '';
    ids.add(switched);
    const member = await addPerson({ ...owner, secret: switched }, 'member');
    ids.add(member.secret);
    expect(ids.size).toBe(3);
    // The earlier id no longer works; the new one does.
    as(owner);
    expect(await currentCaller()).toBeNull();
    as({ ...owner, secret: switched });
    expect((await currentCaller())?.email).toBe(owner.email);
  });

  it('is cleared with the same attributes on sign out, and the session is gone', async () => {
    const p = await company();
    const { signOutAction } = await import('../../app/account-actions');
    const { currentCaller } = await import('./context');
    as(p);
    expect((await run(() => signOutAction())).redirect).toBe('/login');
    const cleared = hoisted.sets.at(-1);
    expect(cleared).toMatchObject({
      name: SESSION_COOKIE,
      value: '',
      options: { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 0 },
    });
    as({ ...p });
    expect(await currentCaller()).toBeNull();
  });
});

describe('what a request can present as a session', () => {
  it('nothing: no cookie, a malformed value, an unknown id, a tampered id, a revoked, an idle or an expired one', async () => {
    const { currentCaller } = await import('./context');
    const p = await company();
    as(p);
    expect((await currentCaller())?.email).toBe(p.email);
    const flip = `${p.secret.slice(0, -1)}${p.secret.endsWith('A') ? 'B' : 'A'}`;
    for (const secret of ['', 'short', 'x'.repeat(44), newToken(), flip]) {
      as({ ...p, secret });
      expect(await currentCaller(), secret).toBeNull();
    }
    as(null);
    expect(await currentCaller()).toBeNull();

    const hash = hashToken(p.secret);
    await sql(
      `UPDATE sessions SET last_seen_at = now() - interval '121 minutes' WHERE id_hash = $1`,
      [hash],
    );
    as(p);
    expect(await currentCaller()).toBeNull();
    await sql(
      `UPDATE sessions SET last_seen_at = now(), expires_at = now() - interval '1 second' WHERE id_hash = $1`,
      [hash],
    );
    expect(await currentCaller()).toBeNull();
  });

  it('another user’s cookie is that user, never the one named anywhere else', async () => {
    const { currentCaller } = await import('./context');
    const a = await company('A GmbH');
    const b = await company('B GmbH');
    as(a);
    expect((await currentCaller())?.userId).toBe(a.userId);
    as(b);
    expect((await currentCaller())?.userId).toBe(b.userId);
    expect((await currentCaller())?.tenantId).toBe(b.tenantId);
  });
});

// --- step-up ---------------------------------------------------------------------------------------------------

describe('step-up: a sign-in within the last 15 minutes for every risky action', () => {
  it('invite: stale session → refused, fresh link queued for the user’s own address, nothing invited', async () => {
    const { inviteAction } = await import('../../app/settings/team/actions');
    const owner = await company();
    await makeStale(owner);
    as(owner);
    const target = `new-${randomUUID().slice(0, 8)}@example.test`;
    expect(
      (await run(() => inviteAction(form({ email: target, role: 'member', days: '30' })))).redirect,
    ).toBe('/settings/team?notice=step-up');
    expect(await stepUpMails(owner.email)).toEqual(['/settings/team']);
    expect((await sql('SELECT 1 FROM invites WHERE email = $1', [target])).rowCount).toBe(0);
    await makeFresh(owner);
    expect(
      (await run(() => inviteAction(form({ email: target, role: 'member', days: '30' })))).redirect,
    ).toBe('/settings/team?notice=invited');
    expect((await sql('SELECT 1 FROM invites WHERE email = $1', [target])).rowCount).toBe(1);
  });

  it('change role: stale → refused and nothing changes; fresh → changed', async () => {
    const { changeRoleAction } = await import('../../app/settings/team/actions');
    const owner = await company();
    const member = await addPerson(owner, 'member');
    await makeStale(owner);
    as(owner);
    expect(
      (await run(() => changeRoleAction(form({ userId: member.userId, role: 'owner' })))).redirect,
    ).toBe('/settings/team?notice=step-up');
    expect(
      (
        await sql<{ role: string }>('SELECT role FROM memberships WHERE user_id = $1', [
          member.userId,
        ])
      ).rows[0]?.role,
    ).toBe('member');
    expect(await stepUpMails(owner.email)).toEqual(['/settings/team']);
    await makeFresh(owner);
    expect(
      (await run(() => changeRoleAction(form({ userId: member.userId, role: 'owner' })))).redirect,
    ).toBe('/settings/team?notice=role-changed');
    expect(
      (
        await sql<{ role: string }>('SELECT role FROM memberships WHERE user_id = $1', [
          member.userId,
        ])
      ).rows[0]?.role,
    ).toBe('owner');
  });

  it('remove a member: stale → refused and nobody is removed; fresh → removed and their sessions end', async () => {
    const { removeMemberAction } = await import('../../app/settings/team/actions');
    const { currentCaller } = await import('./context');
    const owner = await company();
    const member = await addPerson(owner, 'member');
    await makeStale(owner);
    as(owner);
    expect((await run(() => removeMemberAction(form({ userId: member.userId })))).redirect).toBe(
      '/settings/team?notice=step-up',
    );
    expect(await memberCount(owner.tenantId)).toBe(2);
    await makeFresh(owner);
    expect((await run(() => removeMemberAction(form({ userId: member.userId })))).redirect).toBe(
      '/settings/team?notice=removed',
    );
    expect(await memberCount(owner.tenantId)).toBe(1);
    as(member);
    expect(await currentCaller()).toBeNull();
  });

  it('resend an invitation: stale → refused; fresh → sent again', async () => {
    const { inviteAction, resendInviteAction } = await import('../../app/settings/team/actions');
    const owner = await company();
    const email = `res-${randomUUID().slice(0, 8)}@example.test`;
    as(owner);
    await run(() => inviteAction(form({ email, role: 'member', days: '30' })));
    await deliver(mail);
    const id =
      (await sql<{ id: string }>('SELECT id FROM invites WHERE email = $1', [email])).rows[0]?.id ??
      '';
    await makeStale(owner);
    expect((await run(() => resendInviteAction(form({ id })))).redirect).toBe(
      '/settings/team?notice=step-up',
    );
    await makeFresh(owner);
    expect((await run(() => resendInviteAction(form({ id })))).redirect).toBe(
      '/settings/team?notice=invite-resent',
    );
    await deliver(mail);
  });

  it('IBAN and BIC: stale → refused, values kept for the form, a link queued back to the page; fresh → saved and logged masked', async () => {
    const { saveCompanyAction } = await import('../../app/settings/company/actions');
    const { valuesOf } = await import('../settings/company-form');
    const owner = await company();
    const values = valuesOf(DEMO_MASTER_DATA);
    const post = (changes: Record<string, string> = {}) =>
      saveCompanyAction({ status: 'idle' }, form({ ...values, ...changes }));
    await makeStale(owner);
    as(owner);
    const stale = await post();
    expect(stale.status).toBe('step-up');
    expect(await stepUpMails(owner.email)).toEqual(['/settings/company']);
    expect(
      (await sql('SELECT 1 FROM tenant_master_data WHERE tenant_id = $1', [owner.tenantId]))
        .rowCount,
    ).toBe(0);

    await makeFresh(owner);
    expect((await post()).status).toBe('saved');
    // Changing the IBAN later, stale again: refused, the stored one stays.
    await makeStale(owner);
    expect((await post({ iban: 'DE02 1203 0000 0000 2020 51' })).status).toBe('step-up');
    expect(
      (
        await sql<{ iban: string }>(
          `SELECT master #>> '{payment,iban}' AS iban FROM tenant_master_data WHERE tenant_id = $1`,
          [owner.tenantId],
        )
      ).rows[0]?.iban,
    ).toBe('DE89370400440532013000');
    // A change that leaves IBAN and BIC alone needs no fresh sign-in.
    expect((await post({ name: 'Neuer Name GmbH' })).status).toBe('saved');
    await makeFresh(owner);
    expect((await post({ iban: 'DE02 1203 0000 0000 2020 51' })).status).toBe('saved');
    const log = await sql<{ field: string; old_masked: string | null; new_masked: string | null }>(
      `SELECT field, old_masked, new_masked FROM master_data_audit WHERE tenant_id = $1 ORDER BY id`,
      [owner.tenantId],
    );
    expect(log.rows).toEqual([
      { field: 'iban', old_masked: null, new_masked: `${'*'.repeat(18)}3000` },
      { field: 'bic', old_masked: null, new_masked: `${'*'.repeat(7)}FXXX` },
      { field: 'iban', old_masked: `${'*'.repeat(18)}3000`, new_masked: `${'*'.repeat(18)}2051` },
    ]);
    expect(JSON.stringify(log.rows)).not.toContain('DE0212030000');
  });

  it('a validation error is reported before any step-up, and sends no link', async () => {
    const { saveCompanyAction } = await import('../../app/settings/company/actions');
    const { valuesOf } = await import('../settings/company-form');
    const owner = await company();
    await makeStale(owner);
    as(owner);
    const before = (await stepUpMails(owner.email)).length;
    const result = await saveCompanyAction(
      { status: 'idle' },
      form({ ...valuesOf(DEMO_MASTER_DATA), iban: 'DE00 0000' }),
    );
    expect(result).toMatchObject({ status: 'error', errors: { iban: 'invalidIban' } });
    expect((await stepUpMails(owner.email)).length).toBe(before);
  });

  it('the step-up link signs the user in again under a new session and goes back to the page', async () => {
    const { inviteAction } = await import('../../app/settings/team/actions');
    const { confirmLoginAction } = await import('../../app/login/actions');
    const owner = await company();
    await makeStale(owner);
    as(owner);
    await run(() =>
      inviteAction(
        form({ email: `x-${randomUUID().slice(0, 8)}@example.test`, role: 'member', days: '30' }),
      ),
    );
    const link = (await deliver(mail)).get(owner.email);
    expect(link?.nextPath).toBe('/settings/team');
    const out = await run(() =>
      confirmLoginAction(form({ token: link?.token ?? '', email: owner.email })),
    );
    expect(out.redirect).toBe('/settings/team');
    expect(hoisted.jar.get(SESSION_COOKIE)).not.toBe(owner.secret);
    const fresh = await sql<{ fresh: boolean }>(
      `SELECT authenticated_at > now() - interval '1 minute' AS fresh FROM sessions WHERE id_hash = $1`,
      [hashToken(hoisted.jar.get(SESSION_COOKIE) ?? '')],
    );
    expect(fresh.rows[0]?.fresh).toBe(true);
    // One browser, one session: the stale one was ended.
    expect(
      (await sql('SELECT 1 FROM sessions WHERE id_hash = $1', [hashToken(owner.secret)])).rowCount,
    ).toBe(0);
  });
});

// --- the role matrix at action level ----------------------------------------------------------------------------

describe('the guided tour', () => {
  const actions = () => import('../../app/components/tour/actions');
  const done = async (p: Person) =>
    (
      await sql<{ done: boolean }>(
        'SELECT tour_done_at IS NOT NULL AS done FROM users WHERE id = $1',
        [p.userId],
      )
    ).rows[0]?.done;

  it('is remembered for the person of the session, and nobody else', async () => {
    const owner = await company();
    const other = await company();
    const { finishTourAction } = await actions();
    as(null);
    await finishTourAction();
    expect([await done(owner), await done(other)]).toEqual([false, false]);
    as(owner);
    await finishTourAction();
    expect([await done(owner), await done(other)]).toEqual([true, false]);
  });

  // That it never leads to another company is an attack in cross-tenant.db.test.ts.
  it('leads nowhere without a session or without documents', async () => {
    const owner = await company();
    const { tourPagesAction } = await actions();
    const none = { start: '/', review: null, invoice: null, incoming: null };
    as(null);
    expect(await tourPagesAction()).toEqual(none);
    as(owner);
    expect(await tourPagesAction()).toEqual(none);
  });
});

describe('each role against each action', () => {
  const rolesToTry = ['owner', 'member', 'advisor'] as const;
  const cases = [
    ['inviteAction', 'team.manage'],
    ['changeRoleAction', 'team.manage'],
    ['removeMemberAction', 'team.manage'],
    ['resendInviteAction', 'team.manage'],
    ['withdrawInviteAction', 'team.manage'],
    ['saveCompanyAction', 'masterData.write'],
    ['startCheckoutAction', 'billing.manage'],
    ['openPortalAction', 'billing.manage'],
  ] as const;

  it.each(
    cases.flatMap(([action, permission]) =>
      rolesToTry.map((role) => [action, role, permission] as const),
    ),
  )('%s as %s', async (action, role, permission) => {
    const owner = await company();
    await makePro(env.migratorUrl, owner.tenantId); // five people: more than Free has seats for
    const people = {
      owner,
      member: await addPerson(owner, 'member'),
      advisor: await addPerson(owner, 'advisor'),
    };
    const victim = await addPerson(owner, 'member');
    const email = `inv-${randomUUID().slice(0, 8)}@example.test`;
    as(owner);
    const { inviteAction } = await import('../../app/settings/team/actions');
    await run(() => inviteAction(form({ email, role: 'member', days: '30' })));
    const inviteId =
      (await sql<{ id: string }>('SELECT id FROM invites WHERE email = $1', [email])).rows[0]?.id ??
      '';
    const team = await import('../../app/settings/team/actions');
    const { saveCompanyAction } = await import('../../app/settings/company/actions');
    const billing = await import('../../app/settings/billing/actions');
    const { valuesOf } = await import('../settings/company-form');
    await makeFresh(people[role]);
    as(people[role]);

    const calls: Record<(typeof cases)[number][0], () => Promise<unknown>> = {
      inviteAction: () =>
        team.inviteAction(
          form({ email: `n-${randomUUID().slice(0, 8)}@example.test`, role: 'member', days: '30' }),
        ),
      changeRoleAction: () =>
        team.changeRoleAction(form({ userId: victim.userId, role: 'advisor', days: '30' })),
      removeMemberAction: () => team.removeMemberAction(form({ userId: victim.userId })),
      resendInviteAction: () => team.resendInviteAction(form({ id: inviteId })),
      withdrawInviteAction: () => team.withdrawInviteAction(form({ id: inviteId })),
      saveCompanyAction: () =>
        saveCompanyAction({ status: 'idle' }, form(valuesOf(DEMO_MASTER_DATA))),
      startCheckoutAction: () => billing.startCheckoutAction(),
      openPortalAction: () => billing.openPortalAction(),
    };
    const out = await run(calls[action]);
    const allowed = role === 'owner';
    const url = out.redirect ?? '';
    if (allowed) {
      expect(url, `${action} ${permission}`).not.toMatch(/notice=(forbidden|step-up)/);
    } else {
      expect(url, action).toMatch(/notice=forbidden$/);
      // Nothing changed.
      expect(
        (
          await sql<{ role: string }>('SELECT role FROM memberships WHERE user_id = $1', [
            victim.userId,
          ])
        ).rows[0]?.role,
      ).toBe('member');
      expect((await sql('SELECT 1 FROM invites WHERE id = $1', [inviteId])).rowCount).toBe(1);
      expect(
        (await sql('SELECT 1 FROM tenant_master_data WHERE tenant_id = $1', [owner.tenantId]))
          .rowCount,
      ).toBe(0);
    }
    await deliver(mail);
  });
});
