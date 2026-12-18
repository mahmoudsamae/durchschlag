'use server';

import { redirect } from 'next/navigation';

import { authDeps, clientIp } from '../../lib/auth/context';
import { readSessionSecret, writeSessionCookie } from '../../lib/auth/session';
import { confirmSignIn, requestSignIn } from '../../lib/auth/service';

// The two steps of the magic link (ADR-0016). Step 1 asks for a link and answers the same for every address. Step 2
// is the click on the confirm page: only this POST signs in. A mail scanner that merely opens the link (a GET) does
// not.

export type LoginState =
  | { readonly status: 'idle' }
  | { readonly status: 'sent' }
  | { readonly status: 'invalid' }
  | { readonly status: 'too-many' };

export async function requestLinkAction(
  _previous: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const status = await requestSignIn(authDeps(), {
    email: formData.get('email'),
    ip: await clientIp(),
  });
  return { status };
}

export async function confirmLoginAction(formData: FormData): Promise<void> {
  const result = await confirmSignIn(authDeps(), {
    token: formData.get('token'),
    email: formData.get('email'),
    previousSecret: await readSessionSecret(),
  });
  if (!result.ok) redirect('/login?error=link');
  await writeSessionCookie(result.secret);
  redirect(result.nextPath ?? (result.hasTenant ? '/settings/company' : '/onboarding'));
}
