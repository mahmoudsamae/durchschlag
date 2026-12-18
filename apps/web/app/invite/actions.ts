'use server';

import { redirect } from 'next/navigation';

import { authDeps } from '../../lib/auth/context';
import { acceptInvitation } from '../../lib/auth/service';
import { readSessionSecret, writeSessionCookie } from '../../lib/auth/session';

// The click on the invitation page. The address in the link must be the one the invitation names, and the token is
// single use; both are checked by the database in one statement (auth.accept_invite).

export async function acceptInviteAction(formData: FormData): Promise<void> {
  const result = await acceptInvitation(authDeps(), {
    token: formData.get('token'),
    email: formData.get('email'),
    previousSecret: await readSessionSecret(),
  });
  if (!result.ok) redirect(`/invite?error=${result.reason}`);
  await writeSessionCookie(result.secret);
  redirect('/settings/company');
}
