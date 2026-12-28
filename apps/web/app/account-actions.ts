'use server';

import { redirect } from 'next/navigation';

import { authDeps, currentCaller } from '../lib/auth/context';
import { switchCompany, signOut, signOutEverywhere } from '../lib/auth/service';
import { clearSessionCookie, writeSessionCookie } from '../lib/auth/session';

// Account actions of the app shell: sign out, sign out everywhere, switch company.

export async function signOutAction(): Promise<void> {
  const caller = await currentCaller();
  if (caller) await signOut(authDeps(), caller.secret);
  await clearSessionCookie();
  redirect(caller?.kind === 'demo' ? '/demo' : '/login');
}

export async function signOutEverywhereAction(): Promise<void> {
  const caller = await currentCaller();
  if (caller) await signOutEverywhere(authDeps(), caller.secret);
  await clearSessionCookie();
  redirect('/login');
}

/** The company id is only a choice: the database checks it against the user's memberships. */
export async function switchCompanyAction(formData: FormData): Promise<void> {
  const caller = await currentCaller();
  if (caller === null) redirect('/login');
  const result = await switchCompany(authDeps(), caller, formData.get('tenantId'));
  if (!result.ok) redirect('/settings/company?notice=forbidden');
  await writeSessionCookie(result.secret);
  redirect('/settings/company');
}
