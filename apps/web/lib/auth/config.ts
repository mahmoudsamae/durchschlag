import { randomBytes } from 'node:crypto';

// Settings of the sign-in (ADR-0016). Errors name the key, never the value.

type Env = Readonly<Record<string, string | undefined>>;

/** `__Host-` makes the browser refuse the cookie unless it is Secure, has Path=/ and no Domain: no subdomain can set it. */
export const SESSION_COOKIE = '__Host-durchschlag_session';

const production = (env: Env): boolean =>
  env['DEPLOY_ENV'] === 'production' || env['NODE_ENV'] === 'production';

/**
 * RATE_LIMIT_SECRET keys the HMAC of the client IP, of the address and of the IP proof header. In production it is
 * required (32+ characters). In development a missing secret is replaced by a random one per process, so a local run
 * works and the same code path is used.
 */
let ephemeral: string | undefined;
export function authSecret(env: Env = process.env): string {
  const value = env['RATE_LIMIT_SECRET'];
  if (value !== undefined && value !== '') {
    if (value.length < 32) throw new Error('RATE_LIMIT_SECRET must have at least 32 characters');
    return value;
  }
  if (production(env)) throw new Error('RATE_LIMIT_SECRET is not set');
  ephemeral ??= randomBytes(32).toString('hex');
  return ephemeral;
}

/**
 * The one header of our own proxy that carries the client address (for example `cf-connecting-ip` behind
 * Cloudflare). Unset: the address comes from the socket. Never X-Forwarded-For: a client can write that.
 */
export function trustedProxyHeader(env: Env = process.env): string | undefined {
  const value = env['TRUSTED_PROXY']?.trim().toLowerCase();
  if (value === undefined || value === '') return undefined;
  if (!/^[a-z0-9-]{1,64}$/.test(value)) throw new Error('TRUSTED_PROXY must be a header name');
  if (value === 'x-forwarded-for') {
    throw new Error('TRUSTED_PROXY must not be x-forwarded-for: clients can set it');
  }
  return value;
}

/** Refuses to start (`next build`, `next start`) with a broken sign-in configuration in production. */
export function assertAuthConfig(env: Env): void {
  authSecret(env);
  trustedProxyHeader(env);
}
