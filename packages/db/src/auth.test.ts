import { randomUUID } from 'node:crypto';

import { afterAll, describe, expect, inject, it } from 'vitest';

import { resolveSession, revokeAllSessions, revokeSession, signIn, switchSession } from './auth.js';
import { asRole } from './test-support/seed.js';
import {
  ABSOLUTE,
  ask,
  deliver,
  harness,
  IDLE,
  LIMITS,
  signInAs,
  uniqueEmail,
} from './test-support/auth.js';
import { hashToken, newToken } from './tokens.js';

// Magic link, sessions and rate limits against a real PostgreSQL (ADR-0016, security T5).
const env = inject('db');
const h = harness(env);
afterAll(() => h.close());

const resolve = (secret: string, idle = IDLE) =>
  h.db.withAnonymous((tx) => resolveSession(tx, hashToken(secret), idle));
const click = (token: string, email: string, session = newToken()) =>
  h.db
    .withAnonymous((tx) =>
      signIn(tx, {
        tokenHash: hashToken(token),
        email,
        sessionHash: hashToken(session),
        absoluteSeconds: ABSOLUTE,
      }),
    )
    .then((result) => ({ result, session }));
const mailOf = async (email: string, next?: string) => {
  await ask(h, email, { next: next ?? null });
  const mail = (await deliver(h)).get(email);
  if (!mail) throw new Error('no mail');
  return mail;
};

describe('magic link', () => {
  it('signs a new address in (sign-up), and the session resolves to that user', async () => {
    const email = uniqueEmail();
    const { token } = await mailOf(email);
    const { result, session } = await click(token, email);
    expect(result?.userId).toMatch(/^[0-9a-f-]{36}$/);
    const info = await resolve(session);
    expect(info).toMatchObject({ email, tenantId: null, role: null });
  });

  it('signs a known address in again with the same user id', async () => {
    const email = uniqueEmail();
    const first = await signInAs(h, email);
    const second = await signInAs(h, email);
    expect(second.userId).toBe(first.userId);
    expect(second.session).not.toBe(first.session);
  });

  it('is single use: the second click fails, and no second session is created', async () => {
    const email = uniqueEmail();
    const { token } = await mailOf(email);
    expect((await click(token, email)).result).not.toBeNull();
    const again = await click(token, email);
    expect(again.result).toBeNull();
    expect(await resolve(again.session)).toBeNull();
  });

  it('exactly one of many concurrent clicks wins', async () => {
    const email = uniqueEmail();
    const { token } = await mailOf(email);
    const results = await Promise.all(Array.from({ length: 12 }, () => click(token, email)));
    expect(results.filter((r) => r.result !== null)).toHaveLength(1);
  });

  it('expires after its lifetime (15 minutes)', async () => {
    const email = uniqueEmail();
    const { token } = await mailOf(email);
    await asRole(
      env.migratorUrl,
      `UPDATE login_tokens SET expires_at = now() - interval '1 second' WHERE email = $1`,
      [email],
    );
    expect((await click(token, email)).result).toBeNull();
  });

  it('is bound to the address it was sent to (also case-insensitively)', async () => {
    const email = uniqueEmail();
    const { token } = await mailOf(email);
    expect((await click(token, uniqueEmail('other'))).result).toBeNull();
    // The right address still works afterwards: a wrong guess does not burn the token, and case does not matter.
    expect((await click(token, email.toUpperCase())).result).not.toBeNull();
  });

  it('refuses a token that was never issued, and stores only its hash', async () => {
    const email = uniqueEmail();
    expect((await click(newToken(), email)).result).toBeNull();
    const { token } = await mailOf(email);
    const rows = await asRole<{ token_hash: Buffer }>(
      env.migratorUrl,
      'SELECT token_hash FROM login_tokens WHERE email = $1',
      [email],
    );
    expect(rows.rows[0]?.token_hash.equals(hashToken(token))).toBe(true);
    expect(rows.rows[0]?.token_hash.toString('utf8')).not.toContain(token);
  });

  it('a retry of the same outbox row replaces the earlier link', async () => {
    const email = uniqueEmail();
    await ask(h, email);
    const [mail] = await h.mail
      .claim('w1', 50, 60)
      .then((all) => all.filter((m) => m.email === email));
    if (!mail) throw new Error('no mail');
    const first = newToken();
    const second = newToken();
    expect(await h.mail.issueLoginToken(mail, 'w1', hashToken(first), 900)).toBe(true);
    expect(await h.mail.issueLoginToken(mail, 'w1', hashToken(second), 900)).toBe(true);
    expect((await click(first, email)).result).toBeNull();
    expect((await click(second, email)).result).not.toBeNull();
  });

  it('carries the step-up destination, and refuses a destination that is not one of our paths', async () => {
    const email = uniqueEmail();
    const { token, nextPath } = await mailOf(email, '/settings/company');
    expect(nextPath).toBe('/settings/company');
    expect((await click(token, email)).result?.nextPath).toBe('/settings/company');
    for (const bad of [
      'https://evil.example/',
      '//evil.example',
      '/a?b=c',
      '/../x',
      'javascript:1',
    ]) {
      await expect(ask(h, uniqueEmail(), { next: bad })).rejects.toMatchObject({ code: '23514' });
    }
  });
});

describe('request_login: no account enumeration, rate limits', () => {
  it('answers the same for a known and an unknown address, and queues one mail either way', async () => {
    const known = uniqueEmail('known');
    await signInAs(h, known);
    const unknown = uniqueEmail('unknown');
    expect(await ask(h, known)).toBe('queued');
    expect(await ask(h, unknown)).toBe('queued');
    const rows = await asRole<{ email: string; kind: string }>(
      env.migratorUrl,
      'SELECT email, kind FROM email_outbox WHERE email = ANY($1) AND sent_at IS NULL',
      [[known, unknown]],
    );
    expect(rows.rows.map((r) => r.kind)).toEqual(['login', 'login']);
    await deliver(h);
  });

  it('limits per address: the sixth request in a window is refused and queues nothing', async () => {
    const email = uniqueEmail();
    const answers: string[] = [];
    for (let i = 0; i < 7; i++) answers.push(await ask(h, email));
    expect(answers).toEqual([
      'queued',
      'queued',
      'queued',
      'queued',
      'queued',
      'email_limited',
      'email_limited',
    ]);
    const queued = await asRole<{ n: string }>(
      env.migratorUrl,
      'SELECT count(*) AS n FROM email_outbox WHERE email = $1',
      [email],
    );
    expect(Number(queued.rows[0]?.n)).toBe(5);
    await deliver(h);
  });

  it('limits per IP bucket, whatever the address', async () => {
    const ip = randomUUID();
    const limits = { ...LIMITS, ipMax: 3 };
    const answers: string[] = [];
    for (let i = 0; i < 5; i++) answers.push(await ask(h, uniqueEmail(), { ip, limits }));
    expect(answers).toEqual(['queued', 'queued', 'queued', 'ip_limited', 'ip_limited']);
    // Another IP is not affected.
    expect(await ask(h, uniqueEmail(), { limits })).toBe('queued');
    await deliver(h);
  });

  it('counts concurrent requests exactly: with a limit of 5, twenty parallel requests queue exactly five', async () => {
    const email = uniqueEmail();
    const answers = await Promise.all(Array.from({ length: 20 }, () => ask(h, email)));
    expect(answers.filter((a) => a === 'queued')).toHaveLength(5);
    await deliver(h);
  });

  it('starts counting again in the next window', async () => {
    const email = uniqueEmail();
    for (let i = 0; i < 6; i++) await ask(h, email);
    expect(await ask(h, email)).toBe('email_limited');
    await asRole(
      env.migratorUrl,
      `UPDATE rate_limits SET window_start = window_start - interval '1 hour' WHERE bucket = $1`,
      [`e:${email}`],
    );
    expect(await ask(h, email)).toBe('queued');
    await deliver(h);
  });

  it('stores the bucket text it was given and nothing else about the request (no plain IP unless the caller sent one)', async () => {
    const bucket = `ip-hmac-${randomUUID()}`;
    await h.db.withAnonymous((tx) =>
      tx.query('SELECT auth.request_login($1, NULL, $2, $3, 5, 5, 900)', [
        uniqueEmail(),
        `e-${bucket}`,
        bucket,
      ]),
    );
    const rows = await asRole<{ bucket: string }>(
      env.migratorUrl,
      'SELECT bucket FROM rate_limits WHERE bucket LIKE $1',
      [`%${bucket}`],
    );
    expect(rows.rows.map((r) => r.bucket).sort()).toEqual([bucket, `e-${bucket}`].sort());
    await deliver(h);
  });
});

describe('sessions', () => {
  it('stores only the hash of the session id', async () => {
    const { session, userId } = await signInAs(h, uniqueEmail());
    const rows = await asRole<{ id_hash: Buffer }>(
      env.migratorUrl,
      'SELECT id_hash FROM sessions WHERE user_id = $1',
      [userId],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.id_hash.equals(hashToken(session))).toBe(true);
  });

  it('resolves nothing for an unknown id, a tampered id and another user’s id', async () => {
    const a = await signInAs(h, uniqueEmail());
    const b = await signInAs(h, uniqueEmail());
    expect(await resolve(newToken())).toBeNull();
    expect(
      await resolve(`${a.session.slice(0, -1)}${a.session.endsWith('A') ? 'B' : 'A'}`),
    ).toBeNull();
    expect((await resolve(a.session))?.userId).toBe(a.userId);
    expect((await resolve(b.session))?.userId).toBe(b.userId);
    expect(a.userId).not.toBe(b.userId);
  });

  it('ends after the idle timeout, and sliding use keeps it alive', async () => {
    const { session, userId } = await signInAs(h, uniqueEmail());
    await asRole(
      env.migratorUrl,
      `UPDATE sessions SET last_seen_at = now() - interval '119 minutes' WHERE user_id = $1`,
      [userId],
    );
    expect(await resolve(session)).not.toBeNull(); // 119 min idle: still within 2 hours, and it slides
    const seen = await asRole<{ fresh: boolean }>(
      env.migratorUrl,
      `SELECT last_seen_at > now() - interval '1 minute' AS fresh FROM sessions WHERE user_id = $1`,
      [userId],
    );
    expect(seen.rows[0]?.fresh).toBe(true);
    await asRole(
      env.migratorUrl,
      `UPDATE sessions SET last_seen_at = now() - interval '121 minutes' WHERE user_id = $1`,
      [userId],
    );
    expect(await resolve(session)).toBeNull();
  });

  it('ends at its absolute lifetime however active it is', async () => {
    const { session, userId } = await signInAs(h, uniqueEmail());
    await asRole(
      env.migratorUrl,
      `UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1`,
      [userId],
    );
    expect(await resolve(session)).toBeNull();
  });

  it('is gone after sign out, and only that session', async () => {
    const email = uniqueEmail();
    const one = await signInAs(h, email);
    const two = await signInAs(h, email);
    await h.db.withAnonymous((tx) => revokeSession(tx, hashToken(one.session)));
    expect(await resolve(one.session)).toBeNull();
    expect(await resolve(two.session)).not.toBeNull();
  });

  it('"sign out everywhere" ends every session of that user and no one else’s', async () => {
    const email = uniqueEmail();
    const one = await signInAs(h, email);
    const two = await signInAs(h, email);
    const other = await signInAs(h, uniqueEmail());
    const count = await h.db.withAnonymous((tx) => revokeAllSessions(tx, hashToken(one.session)));
    expect(count).toBe(2);
    expect(await resolve(one.session)).toBeNull();
    expect(await resolve(two.session)).toBeNull();
    expect(await resolve(other.session)).not.toBeNull();
  });

  it('rotation gives a new id, keeps the absolute lifetime and the sign-in time, and ends the old id', async () => {
    const { session, userId } = await signInAs(h, uniqueEmail());
    const before = await asRole<{ expires_at: Date; authenticated_at: Date }>(
      env.migratorUrl,
      'SELECT expires_at, authenticated_at FROM sessions WHERE user_id = $1',
      [userId],
    );
    const fresh = newToken();
    const ok = await h.db.withUser(userId, (tx) =>
      switchSession(tx, {
        oldHash: hashToken(session),
        newHash: hashToken(fresh),
        tenantId: null,
        idleSeconds: IDLE,
      }),
    );
    expect(ok).toBe(true);
    expect(await resolve(session)).toBeNull();
    expect(await resolve(fresh)).not.toBeNull();
    const after = await asRole<{ expires_at: Date; authenticated_at: Date }>(
      env.migratorUrl,
      'SELECT expires_at, authenticated_at FROM sessions WHERE user_id = $1',
      [userId],
    );
    expect(after.rows[0]).toEqual(before.rows[0]);
  });

  it('cannot be rotated or moved by another user, nor into a tenant the user does not belong to', async () => {
    const a = await signInAs(h, uniqueEmail());
    const b = await signInAs(h, uniqueEmail());
    const stolen = await h.db.withUser(b.userId, (tx) =>
      switchSession(tx, {
        oldHash: hashToken(a.session),
        newHash: hashToken(newToken()),
        tenantId: null,
        idleSeconds: IDLE,
      }),
    );
    expect(stolen).toBe(false);
    expect(await resolve(a.session)).not.toBeNull();
    const foreignTenant = randomUUID();
    await asRole(env.migratorUrl, 'INSERT INTO tenants (id, name) VALUES ($1, $2)', [
      foreignTenant,
      'Fremde GmbH',
    ]);
    const moved = await h.db.withUser(a.userId, (tx) =>
      switchSession(tx, {
        oldHash: hashToken(a.session),
        newHash: hashToken(newToken()),
        tenantId: foreignTenant,
        idleSeconds: IDLE,
      }),
    );
    expect(moved).toBe(false);
    expect(await resolve(a.session)).toMatchObject({ tenantId: null });
  });

  it('purge removes expired tokens, sessions, windows and old mail, and keeps live ones', async () => {
    const live = await signInAs(h, uniqueEmail());
    const old = await signInAs(h, uniqueEmail());
    await asRole(
      env.migratorUrl,
      `UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE user_id = $1`,
      [old.userId],
    );
    await asRole(
      env.migratorUrl,
      `INSERT INTO rate_limits (bucket, window_start, hits) VALUES ('old', now() - interval '2 days', 1)`,
    );
    const removed = await h.mail.purgeExpired(IDLE);
    expect(removed).toBeGreaterThanOrEqual(2);
    expect(await resolve(live.session)).not.toBeNull();
    const left = await asRole(env.migratorUrl, `SELECT 1 FROM rate_limits WHERE bucket = 'old'`);
    expect(left.rowCount).toBe(0);
  });
});
