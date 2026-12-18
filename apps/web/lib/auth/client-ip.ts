import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { isIP } from 'node:net';

// The client address for rate limiting (ADR-0016). Next.js route handlers and server actions do not see the socket,
// and a header the client sends is the client's word. So the custom server (server.ts) STAMPS the address itself: it
// deletes whatever the client sent under our two header names, reads the address from the socket (or from the one
// header of our own proxy, TRUSTED_PROXY), and writes it with a proof, an HMAC under a secret the client does not
// know. The app trusts the address only when the proof is right. Without the custom server (plain `next start`) no
// proof exists, the address is unknown, and everybody shares one bucket: it fails closed, it cannot be spoofed.

export const CLIENT_IP_HEADER = 'x-durchschlag-client-ip';
export const CLIENT_IP_PROOF_HEADER = 'x-durchschlag-client-ip-proof';

const proof = (secret: string, ip: string): string =>
  createHmac('sha256', secret).update(`client-ip:${ip}`).digest('hex');

/** Strips the IPv4-mapped IPv6 prefix and anything that is not an address. */
export function normalizeIp(value: string | undefined): string | null {
  if (value === undefined) return null;
  let ip = value.trim();
  if (ip.toLowerCase().startsWith('::ffff:') && isIP(ip.slice(7)) === 4) ip = ip.slice(7);
  return isIP(ip) === 0 ? null : ip.toLowerCase();
}

export interface StampOptions {
  readonly secret: string;
  /** Lower-case name of the header of our own proxy; see `trustedProxyHeader`. */
  readonly trustedHeader?: string | undefined;
}

/** Mutates the headers of an incoming request: the only writer of the two headers. */
export function stampClientIp(
  headers: IncomingHttpHeaders,
  remoteAddress: string | undefined,
  options: StampOptions,
): void {
  Reflect.deleteProperty(headers, CLIENT_IP_HEADER);
  Reflect.deleteProperty(headers, CLIENT_IP_PROOF_HEADER);
  let candidate: string | undefined = remoteAddress;
  if (options.trustedHeader !== undefined) {
    const raw = headers[options.trustedHeader];
    // One address, as set by our proxy. A list (a chain somebody extended) is not trusted.
    candidate = typeof raw === 'string' && !raw.includes(',') ? raw : undefined;
  }
  const ip = normalizeIp(candidate);
  if (ip === null) return;
  headers[CLIENT_IP_HEADER] = ip;
  headers[CLIENT_IP_PROOF_HEADER] = proof(options.secret, ip);
}

/** The stamped client address, or null when it is missing or its proof is wrong. */
export function readClientIp(get: (name: string) => string | null, secret: string): string | null {
  const ip = normalizeIp(get(CLIENT_IP_HEADER) ?? undefined);
  const given = get(CLIENT_IP_PROOF_HEADER);
  if (ip === null || given === null) return null;
  const expected = Buffer.from(proof(secret, ip), 'hex');
  const actual = Buffer.from(given, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected) ? ip : null;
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
 * usually holds a whole /64, so rotating inside it must not buy more attempts). Null: unknown.
 */
export function ipBucketId(ip: string | null): string {
  if (ip === null) return 'unknown';
  if (isIP(ip) === 4) return ip;
  return `${expandV6(ip).slice(0, 4).join(':')}::/64`;
}
