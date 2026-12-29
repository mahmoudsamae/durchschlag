import { can, SESSION_IDLE_SECONDS, STEP_UP_SECONDS, type Action } from '@durchschlag/core';
import { hashToken, resolveSession, sharedDb, type Role, type Tx } from '@durchschlag/db';
import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';

import { authSecret } from './config';
import { readClientIp } from './client-ip';
import { readSessionSecret } from './session';
import { requestSignIn, type AuthDeps } from './service';
import { requestId } from '../observability/request';

// Who is asking, and may they? Resolved on the server from the session cookie for EVERY page, server action and
// route handler of a real tenant (ADR-0016). Nothing about the user or the tenant is taken from a request body: the
// tenant is the one of the session, and a switch is checked against the memberships by the database. Role checks use
// the matrix of packages/core, and row level security repeats them in the database (ADR-0002).

export interface Caller {
  readonly userId: string;
  readonly email: string;
  readonly tenantId: string | null;
  readonly role: Role | null;
  readonly authenticatedAt: Date;
  /** `demo`: the visitor of a sandbox (ADR-0006). Same code and rights; limits and mail-confirmed actions ask this. */
  readonly kind: 'user' | 'demo';
  /** The absolute end of the session (of the sandbox, for a demo). */
  readonly expiresAt: Date;
  /** The session secret of the request (for rotation and sign-out). Never put it in a response body or a log. */
  readonly secret: string;
}

export const authDeps = (): AuthDeps => ({ db: sharedDb(), secret: authSecret() });

/** The signed-in user of this request, or null. A missing, tampered, expired, idle or revoked session is null. */
export async function currentCaller(): Promise<Caller | null> {
  const secret = await readSessionSecret();
  if (secret === null) return null;
  const info = await sharedDb().withAnonymous((tx) =>
    resolveSession(tx, hashToken(secret), SESSION_IDLE_SECONDS),
  );
  return info ? { ...info, secret } : null;
}

export type Member = Caller & { readonly tenantId: string; readonly role: Role };

export type Authorized =
  | { readonly ok: true; readonly member: Member }
  | { readonly ok: false; readonly reason: 'unauthenticated' | 'no-tenant' | 'forbidden' };

/** For server actions and route handlers: a result, never a redirect. */
export async function authorize(action: Action): Promise<Authorized> {
  const caller = await currentCaller();
  if (caller === null) return { ok: false, reason: 'unauthenticated' };
  if (caller.tenantId === null || caller.role === null) return { ok: false, reason: 'no-tenant' };
  if (!can(caller.role, action)) return { ok: false, reason: 'forbidden' };
  return { ok: true, member: { ...caller, tenantId: caller.tenantId, role: caller.role } };
}

/** For pages: sign in first, then a company, then 404 for what the role may not see (it does not exist for them). */
export async function requireMember(action: Action): Promise<Member> {
  const result = await authorize(action);
  if (result.ok) return result.member;
  if (result.reason === 'unauthenticated') redirect('/login');
  if (result.reason === 'no-tenant') redirect('/onboarding');
  notFound();
}

/** For pages that need a user but no company yet (onboarding). */
export async function requireUser(): Promise<Caller> {
  const caller = await currentCaller();
  if (caller === null) redirect('/login');
  return caller;
}

/** A transaction in the tenant and as the user of the session. The only way tenant data is touched by pages and actions. */
export async function inTenant<T>(member: Member, fn: (tx: Tx) => Promise<T>): Promise<T> {
  // The request id goes along: every job this transaction creates carries it (ADR-0022).
  const traceId = await requestId();
  return sharedDb().withTenant({ tenantId: member.tenantId, userId: member.userId, traceId }, fn);
}

/** The client address from the trusted proxy header, or null: development, or no usable header (lib/auth/client-ip.ts). */
export async function clientIp(): Promise<string | null> {
  const h = await headers();
  return readClientIp((name) => h.get(name));
}

// --- step-up ---------------------------------------------------------------------------------------------------

/** True when the user proved control of the mailbox within the step-up window (15 minutes). */
export const isFresh = (
  caller: Pick<Caller, 'authenticatedAt'>,
  now: number = Date.now(),
): boolean => now - caller.authenticatedAt.getTime() <= STEP_UP_SECONDS * 1000;

export type StepUp =
  { readonly ok: true } | { readonly ok: false; readonly reason: 'step-up' | 'demo' };

/**
 * Risky actions (changing IBAN or BIC, inviting, changing roles, removing members) need a recent sign-in. If the
 * last one is older, nothing happens, a fresh link goes to the user's own address (it returns to `returnTo`), and the
 * action answers "step-up": the page says "Bitte bestätigen Sie sich erneut". The demo sends no mail, so there these
 * actions do nothing at all, however recent the start is: the page explains why (ADR-0006).
 */
export async function requireFresh(member: Caller, returnTo: string): Promise<StepUp> {
  if (member.kind === 'demo') return { ok: false, reason: 'demo' };
  if (isFresh(member)) return { ok: true };
  await requestSignIn(authDeps(), { email: member.email, next: returnTo, ip: await clientIp() });
  return { ok: false, reason: 'step-up' };
}
