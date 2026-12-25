'use server';

import {
  changeRole,
  createInvite,
  isLastOwnerError,
  leaveCompany,
  removeMember,
  resendInvite,
  withdrawInvite,
  type Role,
} from '@durchschlag/db';
import { redirect } from 'next/navigation';

import { freshOrRedirect, memberOrRedirect, type Notice } from '../../../lib/auth/guard';
import { inTenant } from '../../../lib/auth/context';
import { inviteLimit, resendLimit } from '../../../lib/billing/limits';
import { isUuid, parseEmail } from '../../../lib/auth/service';

// Server actions of the team page. Each one: who is asking (from the session, never from the form), may their role do
// it (matrix of packages/core), is the sign-in recent enough for a risky one, then the change, which row level
// security and the database rules check once more. The browser learns the outcome from a notice code in the URL.

const BACK = '/settings/team';
const done = (notice: Notice): never => redirect(`${BACK}?notice=${notice}`);

const ROLES: readonly string[] = ['owner', 'member', 'advisor'];
const parseRole = (value: unknown): Role | null =>
  typeof value === 'string' && ROLES.includes(value) ? (value as Role) : null;

/** Advisor access always has an end date: 1 to 365 days from now (a database constraint demands the date). */
function advisorEnd(role: Role, days: unknown): Date | null | 'invalid' {
  if (role !== 'advisor') return null;
  const n = Number(days);
  if (!Number.isInteger(n) || n < 1 || n > 365) return 'invalid';
  return new Date(Date.now() + n * 86_400_000);
}

export async function inviteAction(formData: FormData): Promise<void> {
  const member = await memberOrRedirect('team.manage', BACK);
  await freshOrRedirect(member, BACK);
  const email = parseEmail(formData.get('email'));
  const role = parseRole(formData.get('role'));
  if (email === null || role === null) return done('invalid');
  const end = advisorEnd(role, formData.get('days'));
  if (end === 'invalid') return done('invalid');
  let full: boolean;
  try {
    full = await inTenant(member, async (tx) => {
      if (await inviteLimit(tx, email)) return true;
      await createInvite(tx, { email, role, advisorExpiresAt: end });
      return false;
    });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === '55000')
      return done(/already a member/.test(String(error)) ? 'already-member' : 'too-many-invites');
    if (code === '22023') return done('invalid');
    if (code === '42501') return done('forbidden');
    throw error;
  }
  return done(full ? 'seat-limit' : 'invited');
}

export async function resendInviteAction(formData: FormData): Promise<void> {
  const member = await memberOrRedirect('team.manage', BACK);
  await freshOrRedirect(member, BACK);
  const id = formData.get('id');
  if (!isUuid(id)) return done('not-found');
  const outcome = await inTenant(member, async (tx): Promise<Notice> => {
    if (await resendLimit(tx, id)) return 'seat-limit';
    return (await resendInvite(tx, id)) ? 'invite-resent' : 'not-found';
  });
  return done(outcome);
}

export async function withdrawInviteAction(formData: FormData): Promise<void> {
  const member = await memberOrRedirect('team.manage', BACK);
  const id = formData.get('id');
  if (!isUuid(id)) return done('not-found');
  const ok = await inTenant(member, (tx) => withdrawInvite(tx, id));
  return done(ok ? 'invite-withdrawn' : 'not-found');
}

export async function changeRoleAction(formData: FormData): Promise<void> {
  const member = await memberOrRedirect('team.manage', BACK);
  await freshOrRedirect(member, BACK);
  const userId = formData.get('userId');
  const role = parseRole(formData.get('role'));
  if (!isUuid(userId) || role === null) return done('invalid');
  const end = advisorEnd(role, formData.get('days'));
  if (end === 'invalid') return done('invalid');
  try {
    const ok = await inTenant(member, (tx) =>
      changeRole(tx, { userId, role, advisorExpiresAt: end }),
    );
    return done(ok ? 'role-changed' : 'not-found');
  } catch (error) {
    if (isLastOwnerError(error)) return done('last-owner');
    throw error;
  }
}

export async function removeMemberAction(formData: FormData): Promise<void> {
  const member = await memberOrRedirect('team.manage', BACK);
  await freshOrRedirect(member, BACK);
  const userId = formData.get('userId');
  if (!isUuid(userId)) return done('not-found');
  try {
    const ok = await inTenant(member, (tx) => removeMember(tx, userId));
    return done(ok ? 'removed' : 'not-found');
  } catch (error) {
    if (isLastOwnerError(error)) return done('last-owner');
    throw error;
  }
}

/** Every role may leave. The membership removed is the caller's own: no id comes from the form. */
export async function leaveAction(): Promise<void> {
  const member = await memberOrRedirect('invoice.read', BACK);
  try {
    await inTenant(member, (tx) => leaveCompany(tx));
  } catch (error) {
    if (isLastOwnerError(error)) return done('last-owner');
    throw error;
  }
  // The session pointed at the company; its sessions ended with the membership, so the next page starts at sign-in.
  redirect('/login');
}
