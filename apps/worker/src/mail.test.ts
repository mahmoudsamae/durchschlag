import { randomUUID } from 'node:crypto';

import {
  createDb,
  createMailDb,
  createTenant,
  hashToken,
  newToken,
  requestLogin,
  signIn,
  createInvite,
  acceptInvite,
  type MailDb,
} from '@durchschlag/db';
import {
  LOGIN_RATE_LIMITS,
  SESSION_ABSOLUTE_SECONDS,
  SESSION_IDLE_SECONDS,
} from '@durchschlag/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { LogFields } from './log.js';
import { mailpitSender, MemorySender, runMailCycle, type EmailMessage } from './mail.js';
import { env, sql } from './test-support.js';

// The mail worker (ADR-0016): the secret is born here, only its hash is stored, and nothing sensitive is logged.

const db = createDb(env.appUrl);
let mail: MailDb;
beforeAll(() => {
  mail = createMailDb(env.workerUrl);
});
afterAll(async () => {
  await db.close();
  await mail.close();
});

const BASE = 'https://app.example';
const email = () => `mail-${randomUUID().slice(0, 8)}@example.test`;

const ask = (address: string, next: string | null = null) =>
  db.withAnonymous((tx) =>
    requestLogin(tx, {
      email: address,
      next,
      emailBucket: `e:${address}`,
      ipBucket: `i:${randomUUID()}`,
      limits: LOGIN_RATE_LIMITS,
    }),
  );

const logs: { level: string; msg: string; fields: LogFields | undefined }[] = [];
const log = (level: string, msg: string, fields?: LogFields) => {
  logs.push({ level, msg, fields });
};

const cycle = (sender: MemorySender, workerId = 'w-test') =>
  runMailCycle({ db: mail, sender, workerId, baseUrl: BASE, log });

const tokenOf = (message: EmailMessage): string => {
  const match = /token=([A-Za-z0-9_-]{43})/.exec(message.text);
  if (!match?.[1]) throw new Error('no token in the mail');
  return match[1];
};

const clickLogin = (token: string, address: string) =>
  db.withAnonymous((tx) =>
    signIn(tx, {
      tokenHash: hashToken(token),
      email: address,
      sessionHash: hashToken(newToken()),
      absoluteSeconds: SESSION_ABSOLUTE_SECONDS,
    }),
  );

describe('runMailCycle', () => {
  it('mails a login link whose token signs the address in, and stores only its hash', async () => {
    const address = email();
    await ask(address);
    const sender = new MemorySender();
    expect(await cycle(sender)).toEqual({ sent: 1, failed: 0 });
    const [message] = sender.sent;
    expect(message?.to).toBe(address);
    expect(message?.text).toContain(`${BASE}/login/confirm?token=`);
    expect(message?.text).toContain(`email=${encodeURIComponent(address)}`);
    const token = tokenOf(message as EmailMessage);
    const stored = await sql<{ token_hash: Buffer }>(
      env.migratorUrl,
      'SELECT token_hash FROM login_tokens WHERE email = $1',
      [address],
    );
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]?.token_hash.equals(hashToken(token))).toBe(true);
    expect((await clickLogin(token, address))?.userId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('sends the same kind of mail to a known and to an unknown address', async () => {
    const known = email();
    const unknown = email();
    await ask(known);
    const first = new MemorySender();
    await cycle(first);
    await clickLogin(tokenOf(first.sent[0] as EmailMessage), known); // the address is now a user
    await ask(known);
    await ask(unknown);
    const sender = new MemorySender();
    await cycle(sender);
    const shape = (m: EmailMessage) => ({
      subject: m.subject,
      text: m.text.replace(/token=[\w-]+&email=[^\s]+/g, 'LINK'),
      htmlLength: m.html.replace(/token=[\w-]+&amp;|token=[\w-]+&/g, '').length > 0,
    });
    const [a, b] = sender.sent.map(shape);
    expect(a).toEqual(b);
    expect(sender.sent.map((m) => m.to).sort()).toEqual([known, unknown].sort());
  });

  it('a failed send is recorded, retried after a backoff with a NEW link, and the unsent link never works', async () => {
    const address = email();
    await ask(address);
    const failing = new MemorySender();
    failing.failures = [new Error('provider down: secret details')];
    expect(await cycle(failing)).toEqual({ sent: 0, failed: 1 });
    const row = await sql<{
      attempts: number;
      sent_at: Date | null;
      last_error: string;
      wait: number;
    }>(
      env.migratorUrl,
      `SELECT attempts, sent_at, last_error, extract(epoch FROM next_attempt_at - now())::int AS wait FROM email_outbox WHERE email = $1`,
      [address],
    );
    expect(row.rows[0]).toMatchObject({ attempts: 1, sent_at: null, last_error: 'Error' });
    expect(row.rows[0]?.wait).toBeGreaterThan(20); // 30 s backoff after the first failure
    // Not due yet: nothing is sent.
    expect(await cycle(new MemorySender())).toEqual({ sent: 0, failed: 0 });
    await sql(env.migratorUrl, `UPDATE email_outbox SET next_attempt_at = now() WHERE email = $1`, [
      address,
    ]);
    const ok = new MemorySender();
    expect(await cycle(ok)).toEqual({ sent: 1, failed: 0 });
    const live = await sql(env.migratorUrl, 'SELECT 1 FROM login_tokens WHERE email = $1', [
      address,
    ]);
    expect(live.rowCount).toBe(1); // the token of the failed attempt was replaced, not added
    expect((await clickLogin(tokenOf(ok.sent[0] as EmailMessage), address))?.userId).toBeDefined();
  });

  it('gives up after 8 attempts and leaves the row for a person to see', async () => {
    const address = email();
    await ask(address);
    for (let i = 0; i < 9; i++) {
      await sql(
        env.migratorUrl,
        `UPDATE email_outbox SET next_attempt_at = now() WHERE email = $1`,
        [address],
      );
      const failing = new MemorySender();
      failing.failures = [new Error('down')];
      await cycle(failing);
    }
    const row = await sql<{ attempts: number; sent_at: Date | null }>(
      env.migratorUrl,
      'SELECT attempts, sent_at FROM email_outbox WHERE email = $1',
      [address],
    );
    expect(row.rows[0]).toEqual({ attempts: 8, sent_at: null });
  });

  it('a mail that was sent is not sent again', async () => {
    const address = email();
    await ask(address);
    const sender = new MemorySender();
    await cycle(sender);
    await cycle(sender);
    expect(sender.sent.filter((m) => m.to === address)).toHaveLength(1);
  });

  it('carries the step-up destination to the sign-in, not into the link', async () => {
    const address = email();
    await ask(address, '/settings/company');
    const sender = new MemorySender();
    await cycle(sender);
    const message = sender.sent[0] as EmailMessage;
    expect(message.text).not.toContain('settings');
    expect((await clickLogin(tokenOf(message), address))?.nextPath).toBe('/settings/company');
  });

  it('logs no address, token or link', async () => {
    logs.length = 0;
    const address = email();
    await ask(address);
    const sender = new MemorySender();
    sender.failures = [new Error(`cannot reach ${address}`)];
    await cycle(sender);
    await sql(env.migratorUrl, `UPDATE email_outbox SET next_attempt_at = now() WHERE email = $1`, [
      address,
    ]);
    await cycle(sender);
    const text = JSON.stringify(logs);
    expect(logs.length).toBeGreaterThan(0);
    expect(text).not.toContain(address);
    expect(text).not.toContain('token=');
    expect(text).not.toContain(BASE);
  });
});

describe('invitations by mail', () => {
  it('an invitation mail carries a token that accepts the invitation for exactly that address', async () => {
    const owner = email();
    await ask(owner);
    const ownerMail = new MemorySender();
    await cycle(ownerMail);
    const ownerSessionSecret = newToken();
    const ownerUser = await db.withAnonymous((tx) =>
      signIn(tx, {
        tokenHash: hashToken(tokenOf(ownerMail.sent[0] as EmailMessage)),
        email: owner,
        sessionHash: hashToken(ownerSessionSecret),
        absoluteSeconds: SESSION_ABSOLUTE_SECONDS,
      }),
    );
    if (!ownerUser) throw new Error('owner sign-in failed');
    const tenantId = await db.withUser(ownerUser.userId, (tx) =>
      createTenant(tx, {
        name: 'Einlader GmbH',
        oldHash: hashToken(ownerSessionSecret),
        newHash: hashToken(newToken()),
        idleSeconds: SESSION_IDLE_SECONDS,
      }),
    );
    const invitee = email();
    await db.withTenant({ tenantId, userId: ownerUser.userId }, (tx) =>
      createInvite(tx, { email: invitee, role: 'member', advisorExpiresAt: null }),
    );
    const sender = new MemorySender();
    await cycle(sender);
    const message = sender.sent.find((m) => m.to === invitee);
    expect(message?.text).toContain(`${BASE}/invite?token=`);
    const accept = (address: string) =>
      db.withAnonymous((tx) =>
        acceptInvite(tx, {
          tokenHash: hashToken(tokenOf(message as EmailMessage)),
          email: address,
          sessionHash: hashToken(newToken()),
          absoluteSeconds: SESSION_ABSOLUTE_SECONDS,
        }),
      );
    expect(await accept(email())).toBeNull();
    expect((await accept(invitee))?.tenantId).toBe(tenantId);
    expect(await accept(invitee)).toBeNull();
  });
});

describe('mailpitSender', () => {
  const message: EmailMessage = { to: 'a@example.test', subject: 'S', text: 'T', html: '<p>H</p>' };
  const response = (status: number) => new Response('{}', { status });

  it('posts the message to Mailpit’s send API', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const sender = mailpitSender({
      baseUrl: 'http://127.0.0.1:8025',
      fetch: (url, init) => {
        calls.push({ url: url as string, init: init ?? {} });
        return Promise.resolve(response(200));
      },
    });
    await sender.send(message);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://127.0.0.1:8025/api/v1/send');
    expect(JSON.parse(calls[0]?.init.body as string)).toMatchObject({
      To: [{ Email: 'a@example.test' }],
      Subject: 'S',
      Text: 'T',
      HTML: '<p>H</p>',
    });
  });

  it('retries 429 and 5xx with exponential backoff, then succeeds', async () => {
    const statuses = [429, 503, 200];
    const sleeps: number[] = [];
    const sender = mailpitSender({
      baseUrl: 'http://127.0.0.1:8025',
      backoffMs: 100,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      fetch: () => Promise.resolve(response(statuses.shift() ?? 200)),
    });
    await sender.send(message);
    expect(sleeps).toEqual([100, 200]);
  });

  it('gives up after its attempts, and does not retry other 4xx', async () => {
    let calls = 0;
    const tired = mailpitSender({
      baseUrl: 'http://127.0.0.1:8025',
      sleep: () => Promise.resolve(),
      fetch: () => {
        calls += 1;
        return Promise.resolve(response(500));
      },
    });
    await expect(tired.send(message)).rejects.toThrow(/unavailable/);
    expect(calls).toBe(3);
    calls = 0;
    const refused = mailpitSender({
      baseUrl: 'http://127.0.0.1:8025',
      sleep: () => Promise.resolve(),
      fetch: () => {
        calls += 1;
        return Promise.resolve(response(400));
      },
    });
    await expect(refused.send(message)).rejects.toThrow(/refused/);
    expect(calls).toBe(1);
  });

  it('retries a network error like a 5xx', async () => {
    let calls = 0;
    const sender = mailpitSender({
      baseUrl: 'http://127.0.0.1:8025',
      sleep: () => Promise.resolve(),
      fetch: () => {
        calls += 1;
        return calls < 3
          ? Promise.reject(new TypeError('fetch failed'))
          : Promise.resolve(response(200));
      },
    });
    await sender.send(message);
    expect(calls).toBe(3);
  });
});
