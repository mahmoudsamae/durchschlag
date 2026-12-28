import { SESSION_ABSOLUTE_SECONDS } from '@durchschlag/core';
import { isTokenShaped } from '@durchschlag/db';
import { cookies } from 'next/headers';

import { SESSION_COOKIE } from './config';

// The session cookie (ADR-0016, OWASP Session Management cheat sheet). The value is the session secret: 32 random
// bytes, base64url. The database keeps only its sha256.
//   __Host- prefix   the browser rejects it unless Secure, Path=/ and no Domain: a subdomain cannot plant a cookie
//   HttpOnly         scripts cannot read it
//   Secure           never sent over plain http (browsers treat localhost as secure for development)
//   SameSite=Lax     not sent on cross-site POSTs; a link from a mail still arrives signed in
//   Max-Age          as long as the absolute lifetime, never longer; the server decides the real end

const ATTRIBUTES = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  path: '/',
} as const;

/** The session secret of the request, or null when there is no cookie or it is not shaped like one. */
export async function readSessionSecret(): Promise<string | null> {
  const value = (await cookies()).get(SESSION_COOKIE)?.value;
  return isTokenShaped(value) ? value : null;
}

export async function writeSessionCookie(
  secret: string,
  maxAge: number = SESSION_ABSOLUTE_SECONDS,
): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, secret, {
    ...ATTRIBUTES,
    maxAge,
  });
}

export async function clearSessionCookie(): Promise<void> {
  // Same attributes as when it was set: a __Host- cookie can only be overwritten from a Secure, Path=/ response.
  (await cookies()).set(SESSION_COOKIE, '', { ...ATTRIBUTES, maxAge: 0 });
}
