import { randomUUID } from 'node:crypto';

import { createDb, type Db } from '../db.js';
import { createMailDb, type MailDb } from '../outbox.js';
import { hashToken, newToken } from '../tokens.js';
import { acceptInvite, requestLogin, signIn, type RateLimits } from '../auth.js';
import { asRole } from './seed.js';

// Helpers for the account tests: they play the web process (app role) and the worker (worker role) against a real
// database, so a test walks the same path as production: request, outbox, token, mail, click.

export const LIMITS: RateLimits = { emailMax: 5, ipMax: 20, windowSeconds: 900 };
export const IDLE = 2 * 60 * 60;
export const ABSOLUTE = 12 * 60 * 60;

export interface Harness {
  readonly db: Db;
  readonly mail: MailDb;
  close(): Promise<void>;
}

export function harness(env: { appUrl: string; workerUrl: string }): Harness {
  const db = createDb(env.appUrl);
  const mail = createMailDb(env.workerUrl);
  return {
    db,
    mail,
    close: async () => {
      await Promise.all([db.close(), mail.close()]);
    },
  };
}

export const uniqueEmail = (label = 'user'): string =>
  `${label}-${randomUUID().slice(0, 8)}@example.test`;

/** Asks for a login link as the web process would. `ip` is the bucket of the client, any string. */
export const ask = (
  h: Harness,
  email: string,
  options: { next?: string | null; ip?: string; limits?: RateLimits } = {},
) =>
  h.db.withAnonymous((tx) =>
    requestLogin(tx, {
      email,
      next: options.next ?? null,
      emailBucket: `e:${email}`,
      ipBucket: `i:${options.ip ?? randomUUID()}`,
      limits: options.limits ?? LIMITS,
    }),
  );

/** The worker sends every due mail; returns the raw tokens by address (login) or the invite token. */
export async function deliver(
  h: Harness,
  workerId = 'test-worker',
): Promise<Map<string, { kind: 'login' | 'invite'; token: string; nextPath: string | null }>> {
  const sent = new Map<
    string,
    { kind: 'login' | 'invite'; token: string; nextPath: string | null }
  >();
  for (const mail of await h.mail.claim(workerId, 50, 60)) {
    const token = newToken();
    const stored =
      mail.kind === 'login'
        ? await h.mail.issueLoginToken(mail, workerId, hashToken(token), 15 * 60)
        : await h.mail.issueInviteToken(mail, workerId, hashToken(token));
    if (!stored) throw new Error('worker lost its row');
    await h.mail.complete(mail, workerId);
    sent.set(mail.email, { kind: mail.kind, token, nextPath: mail.nextPath });
  }
  return sent;
}

/** Full sign-in as a user would do it: ask, receive, click. Returns the session secret and the user id. */
export async function signInAs(
  h: Harness,
  email: string,
): Promise<{ session: string; userId: string }> {
  await ask(h, email);
  const mail = (await deliver(h)).get(email);
  if (!mail) throw new Error('no mail was sent');
  const session = newToken();
  const result = await h.db.withAnonymous((tx) =>
    signIn(tx, {
      tokenHash: hashToken(mail.token),
      email,
      sessionHash: hashToken(session),
      absoluteSeconds: ABSOLUTE,
    }),
  );
  if (!result) throw new Error('sign-in refused');
  return { session, userId: result.userId };
}

export const accept = (h: Harness, token: string, email: string) => {
  const session = newToken();
  return h.db
    .withAnonymous((tx) =>
      acceptInvite(tx, {
        tokenHash: hashToken(token),
        email,
        sessionHash: hashToken(session),
        absoluteSeconds: ABSOLUTE,
      }),
    )
    .then((result) => ({ result, session }));
};

export const sqlAsMigrator = <T extends Record<string, unknown>>(
  url: string,
  sql: string,
  values: unknown[] = [],
) => asRole<T>(url, sql, values);
