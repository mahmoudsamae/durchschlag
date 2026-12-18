import { isIP } from 'node:net';

import { trustedProxyHeader } from './config';

// The client address for rate limiting (ADR-0016). Route handlers and server actions do not see the socket, and a
// header the client sends is the client's word. In production the app is reachable only through our own proxy (the
// Cloudflare Tunnel on an internal network), which sets ONE header with the real address (for example
// CF-Connecting-IP); TRUSTED_PROXY names it, and only that header is read. Without TRUSTED_PROXY (development) there
// is no client address at all: every request counts against the per-address buckets and one shared "local" bucket.
// X-Forwarded-For, CF-Connecting-IP and everything else are ignored unless they are the configured header.

/** Strips the IPv4-mapped IPv6 prefix and anything that is not an address. */
export function normalizeIp(value: string | undefined): string | null {
  if (value === undefined) return null;
  let ip = value.trim();
  if (ip.toLowerCase().startsWith('::ffff:') && isIP(ip.slice(7)) === 4) ip = ip.slice(7);
  return isIP(ip) === 0 ? null : ip.toLowerCase();
}

/**
 * The client address of a request: the value of the one trusted header, if it is a single valid address. A list
 * ("a, b": a chain somebody extended), a malformed value, a missing header or no TRUSTED_PROXY give null.
 */
export function readClientIp(
  get: (name: string) => string | null,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  const header = trustedProxyHeader(env);
  if (header === undefined) return null;
  const raw = get(header);
  if (raw === null || raw.includes(',')) return null;
  return normalizeIp(raw);
}

/** Expands an IPv6 address to 8 groups of 4 digits. */
function expandV6(ip: string): string[] {
  const [head = '', tail] = ip.split('::');
  const left = head === '' ? [] : head.split(':');
  const right = tail === undefined || tail === '' ? [] : tail.split(':');
  const fill = tail === undefined ? 0 : 8 - left.length - right.length;
  return [...left, ...Array<string>(Math.max(fill, 0)).fill('0'), ...right].map((g) =>
    g.padStart(4, '0'),
  );
}

/**
 * What one client is, for rate limiting: an IPv4 address, or the /64 of an IPv6 address (a single customer
 * usually holds a whole /64, so rotating inside it must not buy more attempts). Null: the shared "local" bucket.
 */
export function ipBucketId(ip: string | null): string {
  if (ip === null) return 'local';
  if (isIP(ip) === 4) return ip;
  return `${expandV6(ip).slice(0, 4).join(':')}::/64`;
}
