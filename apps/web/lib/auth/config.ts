import { randomBytes } from 'node:crypto';

// Settings of the sign-in (ADR-0016). Errors name the key, never the value.

type Env = Readonly<Record<string, string | undefined>>;

/** `__Host-` makes the browser refuse the cookie unless it is Secure, has Path=/ and no Domain: no subdomain can set it. */
export const SESSION_COOKIE = '__Host-durchschlag_session';

/** Same marker as the upload flag (lib/intake/config.ts): `next start` on a developer machine is not production. */
const production = (env: Env): boolean => env['DEPLOY_ENV'] === 'production';

/**
 * RATE_LIMIT_SECRET keys the HMAC of the client IP and of the address in the rate-limit buckets. In production it is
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
 * The one header of our own proxy that carries the client address (for example `cf-connecting-ip` behind the
 * Cloudflare Tunnel). Unset (development): there is no client address. Never X-Forwarded-For: a client can write it.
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

/**
 * Called from instrumentation.ts when the server starts. With DEPLOY_ENV=production the app is reachable only through
 * our proxy, so it must know which header carries the client address, and it needs its secret: otherwise it refuses
 * to start. Outside production both are optional.
 */
export function assertAuthConfig(env: Env): void {
  authSecret(env);
  const header = trustedProxyHeader(env);
  if (production(env) && header === undefined) {
    throw new Error(
      'TRUSTED_PROXY is not set: with DEPLOY_ENV=production the client address needs a trusted proxy header',
    );
  }
}
