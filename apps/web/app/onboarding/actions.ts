'use server';

import { markOnboarding } from '@durchschlag/db';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { authDeps, authorize, currentCaller, inTenant } from '../../lib/auth/context';
import { createCompany } from '../../lib/auth/service';
import { writeSessionCookie } from '../../lib/auth/session';

// First sign-in without a company: create one and become its owner. The user and the session come from the cookie.

export type OnboardingState =
  { readonly status: 'idle' } | { readonly status: 'invalid' | 'too-many-companies' };

export async function createCompanyAction(
  _previous: OnboardingState,
  formData: FormData,
): Promise<OnboardingState> {
  const caller = await currentCaller();
  if (caller === null) redirect('/login');
  const result = await createCompany(authDeps(), caller, formData.get('name'));
  if (!result.ok) {
    if (result.reason === 'no-session') redirect('/login');
    return { status: result.reason };
  }
  await writeSessionCookie(result.secret);
  redirect('/settings/company');
}

/** "Nicht mehr anzeigen" on the checklist: for the person of the session, in the company of the session. */
export async function dismissChecklistAction(): Promise<void> {
  const access = await authorize('invoice.write');
  if (!access.ok) redirect('/login');
  await inTenant(access.member, (tx) => markOnboarding(tx, 'dismissed'));
  revalidatePath('/');
}
