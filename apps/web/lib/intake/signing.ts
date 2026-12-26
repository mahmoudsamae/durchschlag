import { createHmac, timingSafeEqual } from 'node:crypto';

// Signed file URLs (ADR-0013, security T2). A token binds tenant, document and expiry with HMAC-SHA256 under
// FILE_URL_SECRET. The tenant is not in the URL: the files route verifies against the tenant of the request, so a URL
// made for another tenant simply fails. Short expiry; a tampered or expired token fails the same way to the caller.

export const FILE_URL_TTL_SECONDS = 300;
const MIN_SECRET_LENGTH = 32;

export interface FileToken {
  readonly documentId: string;
  /** Unix seconds. */
  readonly expires: number;
  readonly signature: string;
}

export type FileTokenCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'malformed' | 'expired' | 'signature' };

/** The secret, or an error naming the key (never the value). */
export function fileUrlSecret(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const secret = env['FILE_URL_SECRET'] ?? '';
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `FILE_URL_SECRET must be set and have at least ${String(MIN_SECRET_LENGTH)} characters`,
    );
  }
  return secret;
}

/**
 * What a token is for. A token made for a review PDF never opens a final artifact and the other way round: the scope
 * is part of what is signed (ADR-0017). `file` keeps the text of version 1, so earlier tokens stay valid.
 */
export type TokenScope =
  'file' | 'artifact' | 'export' | 'incoming-original' | 'incoming-xml' | 'incoming-report';

const mac = (
  secret: string,
  tenantId: string,
  documentId: string,
  expires: number,
  scope: TokenScope,
): string =>
  createHmac('sha256', secret)
    .update(`durchschlag-${scope}-v1\n${tenantId}\n${documentId}\n${String(expires)}`)
    .digest('base64url');

export function signFileToken(
  secret: string,
  input: { tenantId: string; documentId: string },
  nowSeconds: number,
  ttlSeconds = FILE_URL_TTL_SECONDS,
  scope: TokenScope = 'file',
): FileToken {
  const expires = nowSeconds + ttlSeconds;
  return {
    documentId: input.documentId,
    expires,
    signature: mac(secret, input.tenantId, input.documentId, expires, scope),
  };
}

export const fileUrl = (token: FileToken, base = '/api/files'): string =>
  `${base}/${token.documentId}?e=${String(token.expires)}&s=${token.signature}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function verifyFileToken(
  secret: string,
  tenantId: string,
  token: { documentId: string; expires: string | null; signature: string | null },
  nowSeconds: number,
  scope: TokenScope = 'file',
): FileTokenCheck {
  const expires = Number(token.expires);
  if (
    !UUID.test(token.documentId) ||
    !/^\d{1,12}$/.test(token.expires ?? '') ||
    !/^[A-Za-z0-9_-]{43}$/.test(token.signature ?? '')
  ) {
    return { ok: false, reason: 'malformed' };
  }
  const expected = Buffer.from(mac(secret, tenantId, token.documentId, expires, scope));
  const given = Buffer.from(token.signature ?? '');
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return { ok: false, reason: 'signature' };
  }
  // Checked after the signature, so an expired token proves nothing about a guessed one.
  if (expires <= nowSeconds) return { ok: false, reason: 'expired' };
  return { ok: true };
}
