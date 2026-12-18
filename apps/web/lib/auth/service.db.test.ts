import { randomUUID } from 'node:crypto';

import {
  createDb,
  createMailDb,
  hashToken,
  newToken,
  resolveSession,
  type MailDb,
} from '@durchschlag/db';
import { SESSION_IDLE_SECONDS } from '@durchschlag/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import {
  acceptInvitation,
  allowedNext,
  confirmSignIn,
  createCompany,
  requestSignIn,
  signOut,
  signOutEverywhere,
  switchCompany,
  type AuthDeps,
} from './service';
import { deliver, recording } from './test-support/mail';

// The sign-in use cases against a real PostgreSQL (ADR-0016, security T5).

declare module 'vitest' {
  export interface ProvidedContext {
    db: { migratorUrl: string; appUrl: string; workerUrl: string };
  }
}

const env = inject('db');
const db = createDb(env.appUrl);
let mail: MailDb;
const SECRET = 's'.repeat(40);
const deps: AuthDeps = { db, secret: SECRET };
const address = () => `svc-${randomUUID().slice(0, 8)}@example.test`;
let nextIp = Math.floor(Math.random() * 60_000);
/** A new client address on every call, so no test inherits another test's rate-limit hits. */
const ip = () => {
  nextIp += 1;
  return `10.${String((nextIp >> 16) & 255)}.${String((nextIp >> 8) & 255)}.${String(nextIp & 255)}`;
};

async function asMigrator<T extends pg.QueryResultRow>(text: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: env.migratorUrl });
  await client.connect();
  try {
    return await client.query<T>(text, values);
  } finally {
    await client.end();
  }
}

beforeAll(() => {
  mail = createMailDb(env.workerUrl);
});
afterAll(async () => {
  await db.close();
  await mail.close();
});

const resolve = (secret: string) =>
  db.withAnonymous((tx) => resolveSession(tx, hashToken(secret), SESSION_IDLE_SECONDS));

async function signedIn(email = address()) {
  await requestSignIn(deps, { email, ip: ip() });
  const delivered = (await deliver(mail)).get(email);
  const result = await confirmSignIn(deps, {
    token: delivered?.token,
    email,
    previousSecret: null,
  });
  if (!result.ok) throw new Error('sign-in failed');
  const info = await resolve(result.secret);
  if (!info) throw new Error('no session');
  return { email, secret: result.secret, userId: info.userId };
}

describe('requestSignIn: no account enumeration', () => {
  it('runs the same statements for a known and an unknown address and gives the same answer', async () => {
    const known = (await signedIn()).email;
    const unknown = address();
    const first = recording(db);
    const second = recording(db);
    const a = await requestSignIn({ db: first.db, secret: SECRET }, { email: known, ip: ip() });
    const b = await requestSignIn({ db: second.db, secret: SECRET }, { email: unknown, ip: ip() });
    expect(a).toBe('sent');
    expect(b).toBe(a);
    expect(first.statements.length).toBeGreaterThan(0);
    expect(first.statements).toEqual(second.statements);
    // One interaction, and it never reads `users`.
    expect(first.statements).toHaveLength(1);
    expect(first.statements[0]?.text).not.toMatch(/users/i);
    await deliver(mail);
  });

  it('writes exactly one outbox row for either, and the worker sends the same kind of mail', async () => {
    const known = (await signedIn()).email;
    const unknown = address();
    await requestSignIn(deps, { email: known, ip: ip() });
    await requestSignIn(deps, { email: unknown, ip: ip() });
    const rows = await asMigrator<{ kind: string }>(
      'SELECT kind FROM email_outbox WHERE email = ANY($1) AND sent_at IS NULL',
      [[known, unknown]],
    );
    expect(rows.rows.map((r) => r.kind)).toEqual(['login', 'login']);
    const sent = await deliver(mail);
    expect(sent.get(known)?.kind).toBe('login');
    expect(sent.get(unknown)?.kind).toBe('login');
  });

  it('refuses a malformed address before touching the database', async () => {
    const spy = recording(db);
    for (const bad of ['', 'nope', 'a@', '@b.test', 42, null, undefined, 'a b@c.test']) {
      expect(
        await requestSignIn({ db: spy.db, secret: SECRET }, { email: bad, ip: ip() }),
        String(bad),
      ).toBe('invalid');
    }
    expect(spy.statements).toEqual([]);
  });

  it('normalizes case and whitespace', async () => {
    const email = address();
    expect(await requestSignIn(deps, { email: `  ${email.toUpperCase()} `, ip: ip() })).toBe(
      'sent',
    );
    expect((await deliver(mail)).has(email)).toBe(true);
  });

  it('per address: the limit answers the same as success, and nothing more is queued', async () => {
    const email = address();
    const answers: string[] = [];
    for (let i = 0; i < 8; i++) answers.push(await requestSignIn(deps, { email, ip: ip() }));
    expect(new Set(answers)).toEqual(new Set(['sent']));
    const queued = await asMigrator<{ n: string }>(
      'SELECT count(*) AS n FROM email_outbox WHERE email = $1',
      [email],
    );
    expect(Number(queued.rows[0]?.n)).toBe(5);
    await deliver(mail);
  });

  it('per client: the 21st request from one address is announced as too many', async () => {
    const client = ip();
    const answers: string[] = [];
    for (let i = 0; i < 22; i++)
      answers.push(await requestSignIn(deps, { email: address(), ip: client }));
    expect(answers.slice(0, 20)).toEqual(Array<string>(20).fill('sent'));
    expect(answers.slice(20)).toEqual(['too-many', 'too-many']);
    // Another client is not affected.
    expect(await requestSignIn(deps, { email: address(), ip: ip() })).toBe('sent');
    await deliver(mail);
  });

  it('an unknown client address shares one bucket, so it fails closed', async () => {
    const answers: string[] = [];
    // Limit is per bucket; the shared "unknown" bucket may already hold hits from other tests, so only the tail matters.
    for (let i = 0; i < 25; i++)
      answers.push(await requestSignIn(deps, { email: address(), ip: null }));
    expect(answers.at(-1)).toBe('too-many');
    await deliver(mail);
  });

  it('only a path of ours is accepted as the step-up destination', () => {
    expect(allowedNext('/settings/company')).toBe('/settings/company');
    for (const bad of [
      'https://evil.example',
      '//evil.example',
      '/settings/company?x=1',
      '/other',
      '',
      null,
      7,
    ]) {
      expect(allowedNext(bad), String(bad)).toBeNull();
    }
  });
});

describe('confirmSignIn', () => {
  it('turns the link into a session under a new id', async () => {
    const email = address();
    await requestSignIn(deps, { email, ip: ip() });
    const link = (await deliver(mail)).get(email);
    const result = await confirmSignIn(deps, { token: link?.token, email, previousSecret: null });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.secret).not.toBe(link?.token);
    expect(result.hasTenant).toBe(false);
    expect((await resolve(result.secret))?.email).toBe(email);
  });

  it('refuses a reused link, another address and anything that is not a token, and creates no session', async () => {
    const email = address();
    await requestSignIn(deps, { email, ip: ip() });
    const token = (await deliver(mail)).get(email)?.token;
    expect((await confirmSignIn(deps, { token, email: address(), previousSecret: null })).ok).toBe(
      false,
    );
    expect((await confirmSignIn(deps, { token, email, previousSecret: null })).ok).toBe(true);
    expect((await confirmSignIn(deps, { token, email, previousSecret: null })).ok).toBe(false);
    const spy = recording(db);
    for (const bad of [undefined, '', 'short', 'x'.repeat(44), `${'a'.repeat(42)}!`, 42]) {
      expect(
        (
          await confirmSignIn(
            { db: spy.db, secret: SECRET },
            { token: bad, email, previousSecret: null },
          )
        ).ok,
        String(bad),
      ).toBe(false);
    }
    expect(spy.statements).toEqual([]);
  });

  it('refuses an expired link', async () => {
    const email = address();
    await requestSignIn(deps, { email, ip: ip() });
    const token = (await deliver(mail)).get(email)?.token;
    await asMigrator(
      `UPDATE login_tokens SET expires_at = now() - interval '1 second' WHERE email = $1`,
      [email],
    );
    expect((await confirmSignIn(deps, { token, email, previousSecret: null })).ok).toBe(false);
  });

  it('ends the session that came with the request (step-up replaces it) and returns the destination', async () => {
    const before = await signedIn();
    await requestSignIn(deps, { email: before.email, next: '/settings/company', ip: ip() });
    const link = (await deliver(mail)).get(before.email);
    const result = await confirmSignIn(deps, {
      token: link?.token,
      email: before.email,
      previousSecret: before.secret,
    });
    expect(result.ok && result.nextPath).toBe('/settings/company');
    expect(await resolve(before.secret)).toBeNull();
    if (result.ok) expect((await resolve(result.secret))?.userId).toBe(before.userId);
  });
});

describe('companies and the tenant switcher', () => {
  it('createCompany: owner, new session id, the old one is dead', async () => {
    const user = await signedIn();
    const created = await createCompany(deps, user, '  Bäckerei Muster GmbH ');
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(await resolve(user.secret)).toBeNull();
    expect(await resolve(created.secret)).toMatchObject({ role: 'owner', userId: user.userId });
  });

  it('createCompany refuses an empty or oversized name and a stranger’s session', async () => {
    const a = await signedIn();
    const b = await signedIn();
    expect(await createCompany(deps, a, '   ')).toEqual({ ok: false, reason: 'invalid' });
    expect(await createCompany(deps, a, 'x'.repeat(201))).toEqual({ ok: false, reason: 'invalid' });
    expect(await createCompany(deps, { userId: b.userId, secret: a.secret }, 'Fremd GmbH')).toEqual(
      { ok: false, reason: 'no-session' },
    );
    expect(await resolve(a.secret)).not.toBeNull();
  });

  it('switchCompany moves to a company the user belongs to, and refuses every other id', async () => {
    const owner = await signedIn();
    const first = await createCompany(deps, owner, 'Eins GmbH');
    if (!first.ok) throw new Error('no company');
    const other = await signedIn();
    const foreign = await createCompany(deps, other, 'Zwei GmbH');
    if (!foreign.ok) throw new Error('no company');
    const foreignId = (await resolve(foreign.secret))?.tenantId;
    const session = { userId: owner.userId, secret: first.secret };
    expect(await switchCompany(deps, session, foreignId)).toEqual({ ok: false });
    expect(await switchCompany(deps, session, 'not-a-uuid')).toEqual({ ok: false });
    expect(await switchCompany(deps, session, undefined)).toEqual({ ok: false });
    expect(await switchCompany(deps, session, randomUUID())).toEqual({ ok: false });
    expect(await resolve(first.secret)).not.toBeNull(); // nothing moved
    const own = (await resolve(first.secret))?.tenantId;
    const again = await switchCompany(deps, session, own);
    expect(again.ok).toBe(true);
  });
});

describe('invitations', () => {
  it('acceptInvitation signs the invited address in to the company, refuses reuse, and ends a previous session', async () => {
    const owner = await signedIn();
    const company = await createCompany(deps, owner, 'Einladung GmbH');
    if (!company.ok) throw new Error('no company');
    const tenantId = (await resolve(company.secret))?.tenantId as string;
    const invitee = address();
    await db.withTenant({ tenantId, userId: owner.userId }, (tx) =>
      tx.query(`SELECT auth.create_invite($1, 'member', NULL)`, [invitee]),
    );
    const token = (await deliver(mail)).get(invitee)?.token;
    expect(await acceptInvitation(deps, { token, email: address(), previousSecret: null })).toEqual(
      { ok: false, reason: 'invalid' },
    );
    const stale = await signedIn();
    const accepted = await acceptInvitation(deps, {
      token,
      email: invitee,
      previousSecret: stale.secret,
    });
    expect(accepted.ok).toBe(true);
    if (accepted.ok)
      expect(await resolve(accepted.secret)).toMatchObject({
        email: invitee,
        tenantId,
        role: 'member',
      });
    expect(await resolve(stale.secret)).toBeNull();
    expect(await acceptInvitation(deps, { token, email: invitee, previousSecret: null })).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(
      await acceptInvitation(deps, { token: 'nope', email: invitee, previousSecret: null }),
    ).toEqual({ ok: false, reason: 'invalid' });
  });
});

describe('sign out', () => {
  it('ends this session only, or every session of the user', async () => {
    const email = address();
    const one = await signedIn(email);
    const two = await signedIn(email);
    await signOut(deps, one.secret);
    expect(await resolve(one.secret)).toBeNull();
    expect(await resolve(two.secret)).not.toBeNull();
    const three = await signedIn(email);
    expect(await signOutEverywhere(deps, three.secret)).toBe(2);
    expect(await resolve(two.secret)).toBeNull();
    expect(await resolve(three.secret)).toBeNull();
    expect(newToken()).toHaveLength(43);
  });
});
