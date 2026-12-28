import { randomUUID } from 'node:crypto';

import { DEMO_LIMITS, SESSION_IDLE_SECONDS } from '@durchschlag/core';
import { createDb, createMailDb, hashToken, type MailDb, resolveSession } from '@durchschlag/db';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { confirmSignIn, createCompany, requestSignIn, signOut } from '../auth/service';
import { deliver } from '../auth/test-support/mail';
import { startSandbox, type DemoDeps } from './service';
import type { TurnstileConfig } from './turnstile';

// Starting a sandbox against a real PostgreSQL (ADR-0006), with Cloudflare's answer played by a stub. What the database
// does under many parallel starts is tested in packages/db (demo.test.ts); here: the token, the session, the order.

declare module 'vitest' {
  export interface ProvidedContext {
    db: { migratorUrl: string; appUrl: string; workerUrl: string };
  }
}

const env = inject('db');
const db = createDb(env.appUrl, { max: 12 });
let mail: MailDb;
const turnstile: TurnstileConfig = {
  siteKey: '0x4AAAAAAAsite',
  secret: '0x4AAAAAAAsecret',
  testKeys: false,
  hostname: 'demo.example.test',
};
const answers = (body: unknown) => ({
  fetch: (() => Promise.resolve(Response.json(body))) as typeof fetch,
  retryDelayMs: 0,
});
const yes = answers({ success: true, hostname: turnstile.hostname, action: 'demo-start' });
const deps: DemoDeps = { db, secret: 's'.repeat(40), turnstile, verify: yes };

let next = Math.floor(Math.random() * 60_000);
const ip = () => {
  next += 1;
  return `10.77.${String((next >> 8) & 255)}.${String(next & 255)}`;
};
const start = (extra: Partial<Parameters<typeof startSandbox>[1]> = {}, use: DemoDeps = deps) =>
  startSandbox(use, { token: randomUUID(), ip: ip(), previousSecret: null, ...extra });
const resolve = (secret: string) =>
  db.withAnonymous((tx) => resolveSession(tx, hashToken(secret), SESSION_IDLE_SECONDS));

async function sql<T extends pg.QueryResultRow>(text: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: env.migratorUrl });
  await client.connect();
  try {
    return await client.query<T>(text, values);
  } finally {
    await client.end();
  }
}
const sandboxes = async () =>
  Number((await sql<{ n: string }>('SELECT count(*) AS n FROM demo_sandboxes')).rows[0]?.n);

async function started(extra: Partial<Parameters<typeof startSandbox>[1]> = {}): Promise<string> {
  const result = await start(extra);
  if (!result.ok) throw new Error(result.reason);
  return result.secret;
}
/** A login link for a real person, not used yet. */
async function link(): Promise<{ email: string; token: string }> {
  const email = `demo-${randomUUID().slice(0, 8)}@example.test`;
  await requestSignIn(deps, { email, ip: ip() });
  return { email, token: (await deliver(mail)).get(email)?.token ?? '' };
}

beforeAll(() => {
  mail = createMailDb(env.workerUrl);
});
afterAll(async () => {
  await db.close();
  await mail.close();
});

describe('starting a sandbox', () => {
  it('gives a demo session of 24 hours in a company of its own, without any mail', async () => {
    const before = Number(
      (await sql<{ n: string }>('SELECT count(*) AS n FROM email_outbox')).rows[0]?.n,
    );
    const a = await resolve(await started());
    const b = await resolve(await started());
    expect(a).toMatchObject({ kind: 'demo', role: 'owner' });
    expect(a?.tenantId).not.toBe(b?.tenantId);
    const left = (a?.expiresAt.getTime() ?? 0) - Date.now();
    expect(left).toBeGreaterThan((DEMO_LIMITS.ttlSeconds - 60) * 1000);
    expect(left).toBeLessThanOrEqual(DEMO_LIMITS.ttlSeconds * 1000 + 5_000);
    const after = Number(
      (await sql<{ n: string }>('SELECT count(*) AS n FROM email_outbox')).rows[0]?.n,
    );
    expect(after).toBe(before);
  });

  it.each([
    ['no token', { token: undefined }, yes, 'check-failed'],
    ['an empty token', { token: '' }, yes, 'check-failed'],
    ['a refused token', {}, answers({ success: false }), 'check-failed'],
    [
      'Cloudflare not reachable',
      {},
      { fetch: () => Promise.reject(new TypeError('fetch failed')), retryDelayMs: 0 },
      'check-unavailable',
    ],
  ] as const)('%s: nothing is created', async (_, input, verify, reason) => {
    const before = await sandboxes();
    expect(await start(input, { ...deps, verify })).toEqual({ ok: false, reason });
    expect(await sandboxes()).toBe(before);
  });

  it('one token opens one sandbox, also when it is sent ten times at once', async () => {
    const before = await sandboxes();
    const token = randomUUID();
    const results = await Promise.all(Array.from({ length: 10 }, () => start({ token })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(new Set(results.flatMap((r) => (r.ok ? [] : [r.reason])))).toEqual(
      new Set(['check-failed']),
    );
    expect(await sandboxes()).toBe(before + 1);
  });

  it('the fourth start of one address in an hour is refused; another address still starts', async () => {
    const address = ip();
    const results = await Promise.all(Array.from({ length: 6 }, () => start({ ip: address })));
    expect(results.filter((r) => r.ok)).toHaveLength(DEMO_LIMITS.startsPerClient);
    expect(await start({ ip: address })).toEqual({ ok: false, reason: 'too-many' });
    expect((await start()).ok).toBe(true);
  });

  it('full: a friendly refusal, and the attempt does not count', async () => {
    const address = ip();
    const full = { ...deps, maxLive: 0 };
    for (let i = 0; i < 5; i += 1) {
      expect(await start({ ip: address }, full)).toEqual({ ok: false, reason: 'busy' });
    }
    expect((await start({ ip: address })).ok).toBe(true);
  });
});

describe('demo session and real account', () => {
  it('"Neu starten" ends the old sandbox only when the new one exists', async () => {
    const old = await started();
    const refused = await start(
      { previousSecret: old },
      { ...deps, verify: answers({ success: false }) },
    );
    expect(refused.ok).toBe(false);
    expect(await resolve(old)).not.toBeNull();
    const fresh = await started({ previousSecret: old });
    expect(await resolve(old)).toBeNull();
    expect(await resolve(fresh)).toMatchObject({ kind: 'demo' });
  });

  it('signing in with a real account ends the demo first; a wrong link leaves it running', async () => {
    const demo = await started();
    const { email, token } = await link();
    const wrong = await confirmSignIn(deps, { token: 'x'.repeat(43), email, previousSecret: demo });
    expect(wrong.ok).toBe(false);
    expect(await resolve(demo)).toMatchObject({ kind: 'demo' });

    const right = await confirmSignIn(deps, { token, email, previousSecret: demo });
    if (!right.ok) throw new Error('sign-in failed');
    expect(await resolve(demo)).toBeNull();
    expect(await resolve(right.secret)).toMatchObject({ kind: 'user' });
  });

  it('with a real session no sandbox starts, and that session stays', async () => {
    const { email, token } = await link();
    const user = await confirmSignIn(deps, { token, email, previousSecret: null });
    if (!user.ok) throw new Error('sign-in failed');
    const before = await sandboxes();
    expect(await start({ previousSecret: user.secret })).toEqual({
      ok: false,
      reason: 'signed-in',
    });
    expect(await sandboxes()).toBe(before);
    expect(await resolve(user.secret)).not.toBeNull();
  });

  it('a demo visitor cannot create a second company, and signing out ends the sandbox', async () => {
    const demo = await started();
    const caller = await resolve(demo);
    if (!caller) throw new Error('no session');
    const count = async () =>
      Number((await sql<{ n: string }>('SELECT count(*) AS n FROM tenants')).rows[0]?.n);
    const before = await count();
    const second = await createCompany(deps, { ...caller, secret: demo }, 'Noch eine GmbH');
    expect(second.ok).toBe(false);
    expect(await count()).toBe(before);
    await signOut(deps, demo);
    expect(await resolve(demo)).toBeNull();
    const row = await sql<{ gone: boolean }>(
      'SELECT expires_at <= now() AS gone FROM demo_sandboxes WHERE tenant_id = $1',
      [caller.tenantId],
    );
    expect(row.rows[0]?.gone).toBe(true);
  });
});
