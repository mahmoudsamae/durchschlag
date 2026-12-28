import { isValidIban, TenantMasterDataSchema, type TenantMasterData } from '@durchschlag/core';

import type { Tx } from './db.js';

// Accounts, sessions, companies and the team (ADR-0016). Every function here calls one SECURITY DEFINER function of
// the schema `auth` (or reads a tenant table under RLS); the runtime role has no privilege on the account tables.
// Callers pass the HASH of a token or session id (tokens.ts), never the secret itself.

export type Role = 'owner' | 'member' | 'advisor';

export interface SessionInfo {
  readonly userId: string;
  readonly email: string;
  /** The tenant of the session, or null: none chosen yet, or the user no longer belongs to it. */
  readonly tenantId: string | null;
  /** The role in that tenant, read from the memberships now. */
  readonly role: Role | null;
  /** When the user last proved control of the mailbox. */
  readonly authenticatedAt: Date;
  /** `demo`: the visitor of a sandbox (demo.ts). Such a session never reaches another company. */
  readonly kind: 'user' | 'demo';
  /** The absolute end of the session; for a demo session also the end of its sandbox. */
  readonly expiresAt: Date;
}

export interface RateLimits {
  readonly emailMax: number;
  readonly ipMax: number;
  readonly windowSeconds: number;
}

export type LoginRequest = 'queued' | 'email_limited' | 'ip_limited';

/**
 * The only database interaction of "send me a link", for any address. The two buckets are keyed hashes (HMAC) of
 * the address and of the client IP, computed by the caller. It does not read `users`: it cannot tell known from
 * unknown addresses.
 */
export async function requestLogin(
  tx: Tx,
  input: {
    email: string;
    next: string | null;
    emailBucket: string;
    ipBucket: string;
    limits: RateLimits;
  },
): Promise<LoginRequest> {
  const r = await tx.query<{ result: LoginRequest }>(
    'SELECT auth.request_login($1, $2, $3, $4, $5, $6, $7) AS result',
    [
      input.email,
      input.next,
      input.emailBucket,
      input.ipBucket,
      input.limits.emailMax,
      input.limits.ipMax,
      input.limits.windowSeconds,
    ],
  );
  return r.rows[0]?.result ?? 'ip_limited';
}

/** Consumes a login token and starts a session. Null when the token is unknown, used, expired or for another address. */
export async function signIn(
  tx: Tx,
  input: { tokenHash: Buffer; email: string; sessionHash: Buffer; absoluteSeconds: number },
): Promise<{ userId: string; nextPath: string | null } | null> {
  const r = await tx.query<{ user_id: string; next_path: string | null }>(
    'SELECT user_id, next_path FROM auth.sign_in($1, $2, $3, $4)',
    [input.tokenHash, input.email, input.sessionHash, input.absoluteSeconds],
  );
  const row = r.rows[0];
  return row ? { userId: row.user_id, nextPath: row.next_path } : null;
}

export async function resolveSession(
  tx: Tx,
  sessionHash: Buffer,
  idleSeconds: number,
): Promise<SessionInfo | null> {
  const r = await tx.query<{
    user_id: string;
    email: string;
    tenant_id: string | null;
    role: Role | null;
    authenticated_at: Date;
    kind: 'user' | 'demo';
    expires_at: Date;
  }>('SELECT * FROM auth.resolve_session($1, $2)', [sessionHash, idleSeconds]);
  const row = r.rows[0];
  if (!row) return null;
  return {
    userId: row.user_id,
    email: row.email,
    tenantId: row.tenant_id,
    role: row.role,
    authenticatedAt: row.authenticated_at,
    kind: row.kind,
    expiresAt: row.expires_at,
  };
}

/** New session id, optionally another tenant (checked against the memberships). Run inside `withUser`. */
export async function switchSession(
  tx: Tx,
  input: { oldHash: Buffer; newHash: Buffer; tenantId: string | null; idleSeconds: number },
): Promise<boolean> {
  const r = await tx.query<{ ok: boolean }>('SELECT auth.switch_session($1, $2, $3, $4) AS ok', [
    input.oldHash,
    input.newHash,
    input.tenantId,
    input.idleSeconds,
  ]);
  return r.rows[0]?.ok === true;
}

export async function revokeSession(tx: Tx, sessionHash: Buffer): Promise<void> {
  await tx.query('SELECT auth.revoke_session($1)', [sessionHash]);
}

/** Ends every session of the user behind this one. Returns how many there were. */
export async function revokeAllSessions(tx: Tx, sessionHash: Buffer): Promise<number> {
  const r = await tx.query<{ n: number }>('SELECT auth.revoke_all_sessions($1) AS n', [
    sessionHash,
  ]);
  return r.rows[0]?.n ?? 0;
}

/** Creates a company with the user as owner and moves the session to it under a new id. Run inside `withUser`. */
export async function createTenant(
  tx: Tx,
  input: { name: string; oldHash: Buffer; newHash: Buffer; idleSeconds: number },
): Promise<string> {
  const r = await tx.query<{ id: string }>('SELECT auth.create_tenant($1, $2, $3, $4) AS id', [
    input.name,
    input.oldHash,
    input.newHash,
    input.idleSeconds,
  ]);
  const id = r.rows[0]?.id;
  if (!id) throw new Error('createTenant returned no id');
  return id;
}

export interface MyTenant {
  readonly tenantId: string;
  readonly name: string;
  readonly role: Role;
}

/** The companies of the context user (inside `withUser` or `withTenant`). */
export async function myTenants(tx: Tx): Promise<MyTenant[]> {
  const r = await tx.query<{ tenant_id: string; name: string; role: Role }>(
    'SELECT tenant_id, name, role FROM auth.my_tenants()',
  );
  return r.rows.map((row) => ({ tenantId: row.tenant_id, name: row.name, role: row.role }));
}

export interface TeamMember {
  readonly userId: string;
  readonly email: string;
  readonly role: Role;
  readonly advisorExpiresAt: Date | null;
  readonly since: Date;
}

export async function team(tx: Tx): Promise<TeamMember[]> {
  const r = await tx.query<{
    user_id: string;
    email: string;
    role: Role;
    advisor_expires_at: Date | null;
    created_at: Date;
  }>('SELECT user_id, email, role, advisor_expires_at, created_at FROM auth.team()');
  return r.rows.map((row) => ({
    userId: row.user_id,
    email: row.email,
    role: row.role,
    advisorExpiresAt: row.advisor_expires_at,
    since: row.created_at,
  }));
}

export interface PendingInvite {
  readonly id: string;
  readonly email: string;
  readonly role: Role;
  readonly advisorExpiresAt: Date | null;
  readonly expiresAt: Date;
}

/** Owner only (RLS): open invitations of the current tenant. */
export async function pendingInvites(tx: Tx): Promise<PendingInvite[]> {
  const r = await tx.query<{
    id: string;
    email: string;
    role: Role;
    advisor_expires_at: Date | null;
    expires_at: Date;
  }>(
    `SELECT id, email, role, advisor_expires_at, expires_at FROM invites
      WHERE accepted_at IS NULL ORDER BY created_at`,
  );
  return r.rows.map((row) => ({
    id: row.id,
    email: row.email,
    role: row.role,
    advisorExpiresAt: row.advisor_expires_at,
    expiresAt: row.expires_at,
  }));
}

export async function createInvite(
  tx: Tx,
  input: { email: string; role: Role; advisorExpiresAt: Date | null },
): Promise<string> {
  const r = await tx.query<{ id: string }>('SELECT auth.create_invite($1, $2, $3) AS id', [
    input.email,
    input.role,
    input.advisorExpiresAt,
  ]);
  const id = r.rows[0]?.id;
  if (!id) throw new Error('createInvite returned no id');
  return id;
}

export async function resendInvite(tx: Tx, inviteId: string): Promise<boolean> {
  const r = await tx.query<{ ok: boolean }>('SELECT auth.resend_invite($1) AS ok', [inviteId]);
  return r.rows[0]?.ok === true;
}

export async function withdrawInvite(tx: Tx, inviteId: string): Promise<boolean> {
  const r = await tx.query('DELETE FROM invites WHERE id = $1 AND accepted_at IS NULL', [inviteId]);
  return r.rowCount === 1;
}

/** Accepts an invitation and starts a session in its tenant. Null: unknown, used, expired or wrong address. */
export async function acceptInvite(
  tx: Tx,
  input: { tokenHash: Buffer; email: string; sessionHash: Buffer; absoluteSeconds: number },
): Promise<{ userId: string; tenantId: string } | null> {
  const r = await tx.query<{ user_id: string; tenant_id: string }>(
    'SELECT user_id, tenant_id FROM auth.accept_invite($1, $2, $3, $4)',
    [input.tokenHash, input.email, input.sessionHash, input.absoluteSeconds],
  );
  const row = r.rows[0];
  return row ? { userId: row.user_id, tenantId: row.tenant_id } : null;
}

/** Owner only (RLS). False when nobody matched. The database refuses to demote the last owner (55000). */
export async function changeRole(
  tx: Tx,
  input: { userId: string; role: Role; advisorExpiresAt: Date | null },
): Promise<boolean> {
  const r = await tx.query(
    `UPDATE memberships SET role = $2, advisor_expires_at = $3
      WHERE tenant_id = app.current_tenant_id() AND user_id = $1`,
    [input.userId, input.role, input.advisorExpiresAt],
  );
  return r.rowCount === 1;
}

/** Owner only (RLS). The database keeps the last owner (55000). */
export async function removeMember(tx: Tx, userId: string): Promise<boolean> {
  const r = await tx.query(
    'DELETE FROM memberships WHERE tenant_id = app.current_tenant_id() AND user_id = $1',
    [userId],
  );
  return r.rowCount === 1;
}

/** The caller leaves the current company. The database keeps the last owner (55000). */
export async function leaveCompany(tx: Tx): Promise<boolean> {
  const r = await tx.query<{ ok: boolean }>('SELECT auth.leave_company() AS ok');
  return r.rows[0]?.ok === true;
}

/** True when the error is the database refusing to remove or demote the last owner. */
export const isLastOwnerError = (error: unknown): boolean =>
  (error as { code?: string }).code === '55000' &&
  /last owner/.test((error as { message?: string }).message ?? '');

// --- master data -----------------------------------------------------------------------------------------------

export class InvalidMasterDataError extends Error {}

/** The master data of the current tenant, validated on the way out. Null when none has been entered yet. */
export async function getMasterData(tx: Tx): Promise<TenantMasterData | null> {
  const r = await tx.query<{ master: unknown }>(
    'SELECT master FROM tenant_master_data WHERE tenant_id = app.current_tenant_id()',
  );
  const row = r.rows[0];
  if (!row) return null;
  const parsed = TenantMasterDataSchema.safeParse(row.master);
  if (!parsed.success)
    throw new InvalidMasterDataError('stored master data no longer matches the contract');
  return parsed.data;
}

/** Validates and stores the master data of the current tenant (owner only, RLS). The IBAN is checked here too. */
export async function saveMasterData(tx: Tx, master: unknown): Promise<TenantMasterData> {
  const parsed = TenantMasterDataSchema.safeParse(master);
  if (!parsed.success || !isValidIban(parsed.data.payment.iban)) {
    throw new InvalidMasterDataError('master data does not match the contract');
  }
  const r = await tx.query(
    `INSERT INTO tenant_master_data (tenant_id, master) VALUES (app.current_tenant_id(), $1)
     ON CONFLICT (tenant_id) DO UPDATE SET master = excluded.master`,
    [JSON.stringify(parsed.data)],
  );
  if (r.rowCount !== 1) throw new Error('master data was not saved');
  return parsed.data;
}

export interface PaymentAuditEntry {
  readonly field: 'iban' | 'bic';
  readonly userId: string | null;
  readonly oldMasked: string | null;
  readonly newMasked: string | null;
  readonly at: Date;
}

/** Owner only (RLS): changes of IBAN and BIC, newest first, values masked except the last 4 characters. */
export async function paymentAudit(tx: Tx): Promise<PaymentAuditEntry[]> {
  const r = await tx.query<{
    field: 'iban' | 'bic';
    user_id: string | null;
    old_masked: string | null;
    new_masked: string | null;
    at: Date;
  }>('SELECT field, user_id, old_masked, new_masked, at FROM master_data_audit ORDER BY id DESC');
  return r.rows.map((row) => ({
    field: row.field,
    userId: row.user_id,
    oldMasked: row.old_masked,
    newMasked: row.new_masked,
    at: row.at,
  }));
}
