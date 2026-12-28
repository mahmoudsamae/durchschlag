import {
  LOGIN_RATE_LIMITS,
  SESSION_ABSOLUTE_SECONDS,
  SESSION_IDLE_SECONDS,
  STEP_UP_RETURN_PATHS,
} from '@durchschlag/core';
import {
  acceptInvite,
  createTenant,
  endDemo,
  hashToken,
  isTokenShaped,
  newToken,
  requestLogin,
  resolveSession,
  revokeAllSessions,
  revokeSession,
  signIn,
  switchSession,
  type Db,
} from '@durchschlag/db';
import { z } from 'zod';

import { emailBucket, ipBucket } from './buckets';

// The sign-in use cases (ADR-0016), free of Next.js: each takes the database handle and the secret it needs, so a
// test can run them against a real PostgreSQL. The server actions are thin wrappers (cookies in, cookies out).
//
// A demo session (ADR-0006) and a real account never share a browser: signing in, accepting an invitation and signing
// out end the sandbox in the same transaction. A link that does not work leaves it running.

export interface AuthDeps {
  readonly db: Db;
  /** RATE_LIMIT_SECRET: keys the rate-limit buckets. */
  readonly secret: string;
}

const EmailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

/** A normalized address, or null. */
export function parseEmail(value: unknown): string | null {
  const parsed = EmailSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Where a step-up sign-in may return to: a path from our own short list, nothing the request made up. */
export function allowedNext(value: unknown): string | null {
  return typeof value === 'string' && (STEP_UP_RETURN_PATHS as readonly string[]).includes(value)
    ? value
    : null;
}

export type SignInRequest = 'sent' | 'too-many' | 'invalid';

/**
 * "Send me a link". The answer is `sent` whether or not the address has an account, and also when this address has
 * asked too often (the caller learns nothing from a limit). Only the client's own limit is announced.
 * The work is one database call with the same shape for every address (auth.request_login); the mail is sent later
 * by the worker.
 */
export async function requestSignIn(
  deps: AuthDeps,
  input: { email: unknown; next?: unknown; ip: string | null },
): Promise<SignInRequest> {
  const email = parseEmail(input.email);
  if (email === null) return 'invalid';
  const result = await deps.db.withAnonymous((tx) =>
    requestLogin(tx, {
      email,
      next: allowedNext(input.next),
      emailBucket: emailBucket(deps.secret, email),
      ipBucket: ipBucket(deps.secret, input.ip),
      limits: LOGIN_RATE_LIMITS,
    }),
  );
  return result === 'ip_limited' ? 'too-many' : 'sent';
}

export type Confirmed =
  | {
      readonly ok: true;
      /** The new session secret for the cookie. */
      readonly secret: string;
      readonly nextPath: string | null;
      readonly hasTenant: boolean;
    }
  | { readonly ok: false };

/**
 * The click on the confirm page: consumes the link and starts a session under a NEW id. A session that came with the
 * request (a step-up from a signed-in browser) is ended: one browser, one session.
 */
export async function confirmSignIn(
  deps: AuthDeps,
  input: { token: unknown; email: unknown; previousSecret: string | null },
): Promise<Confirmed> {
  const email = parseEmail(input.email);
  if (!isTokenShaped(input.token) || email === null) return { ok: false };
  const secret = newToken();
  const result = await deps.db.withAnonymous(async (tx) => {
    const signedIn = await signIn(tx, {
      tokenHash: hashToken(input.token as string),
      email,
      sessionHash: hashToken(secret),
      absoluteSeconds: SESSION_ABSOLUTE_SECONDS,
    });
    if (signedIn && input.previousSecret) await endDemo(tx, hashToken(input.previousSecret));
    return signedIn;
  });
  if (!result) return { ok: false };
  const info = await deps.db.withAnonymous(async (tx) => {
    if (input.previousSecret) await revokeSession(tx, hashToken(input.previousSecret));
    return resolveSession(tx, hashToken(secret), SESSION_IDLE_SECONDS);
  });
  return {
    ok: true,
    secret,
    nextPath: allowedNext(result.nextPath),
    hasTenant: info?.tenantId != null,
  };
}

export type Accepted =
  | { readonly ok: true; readonly secret: string }
  | { readonly ok: false; readonly reason: 'invalid' | 'already-member' };

/** The click on the invitation page. The session secret is born here, like in `confirmSignIn`. */
export async function acceptInvitation(
  deps: AuthDeps,
  input: { token: unknown; email: unknown; previousSecret: string | null },
): Promise<Accepted> {
  const email = parseEmail(input.email);
  if (!isTokenShaped(input.token) || email === null) return { ok: false, reason: 'invalid' };
  const secret = newToken();
  try {
    const result = await deps.db.withAnonymous(async (tx) => {
      const accepted = await acceptInvite(tx, {
        tokenHash: hashToken(input.token as string),
        email,
        sessionHash: hashToken(secret),
        absoluteSeconds: SESSION_ABSOLUTE_SECONDS,
      });
      if (accepted && input.previousSecret) await endDemo(tx, hashToken(input.previousSecret));
      return accepted;
    });
    if (!result) return { ok: false, reason: 'invalid' };
  } catch (error) {
    if ((error as { code?: string }).code === '55000')
      return { ok: false, reason: 'already-member' };
    throw error;
  }
  if (input.previousSecret) {
    await deps.db.withAnonymous((tx) =>
      revokeSession(tx, hashToken(input.previousSecret as string)),
    );
  }
  return { ok: true, secret };
}

export const CompanyNameSchema = z.string().trim().min(1).max(200);

export type Created =
  | { readonly ok: true; readonly secret: string }
  | { readonly ok: false; readonly reason: 'invalid' | 'too-many-companies' | 'no-session' };

/** First sign-in without a membership: a company, with the caller as owner, and the session moves to it. */
export async function createCompany(
  deps: AuthDeps,
  caller: { userId: string; secret: string },
  name: unknown,
): Promise<Created> {
  const parsed = CompanyNameSchema.safeParse(name);
  if (!parsed.success) return { ok: false, reason: 'invalid' };
  const next = newToken();
  try {
    await deps.db.withUser(caller.userId, (tx) =>
      createTenant(tx, {
        name: parsed.data,
        oldHash: hashToken(caller.secret),
        newHash: hashToken(next),
        idleSeconds: SESSION_IDLE_SECONDS,
      }),
    );
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === '55000') return { ok: false, reason: 'too-many-companies' };
    if (code === '42501') return { ok: false, reason: 'no-session' };
    throw error;
  }
  return { ok: true, secret: next };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);

/**
 * The tenant switcher: the chosen company is checked against the memberships by the database, and the session gets
 * a new id. A tenant id from the request is only ever a CHOICE; it counts only if a membership backs it.
 */
export async function switchCompany(
  deps: AuthDeps,
  caller: { userId: string; secret: string },
  tenantId: unknown,
): Promise<{ ok: true; secret: string } | { ok: false }> {
  if (!isUuid(tenantId)) return { ok: false };
  const next = newToken();
  const done = await deps.db.withUser(caller.userId, (tx) =>
    switchSession(tx, {
      oldHash: hashToken(caller.secret),
      newHash: hashToken(next),
      tenantId,
      idleSeconds: SESSION_IDLE_SECONDS,
    }),
  );
  return done ? { ok: true, secret: next } : { ok: false };
}

export const signOut = (deps: AuthDeps, secret: string): Promise<void> =>
  deps.db.withAnonymous(async (tx) => {
    if (!(await endDemo(tx, hashToken(secret)))) await revokeSession(tx, hashToken(secret));
  });

/** Ends every session of the user behind this one. */
export const signOutEverywhere = (deps: AuthDeps, secret: string): Promise<number> =>
  deps.db.withAnonymous(async (tx) =>
    (await endDemo(tx, hashToken(secret))) ? 1 : revokeAllSessions(tx, hashToken(secret)),
  );
