import type { IncomingHttpHeaders } from 'node:http';

import { describe, expect, it } from 'vitest';

import { emailBucket, ipBucket } from './buckets';
import {
  CLIENT_IP_HEADER,
  CLIENT_IP_PROOF_HEADER,
  ipBucketId,
  normalizeIp,
  readClientIp,
  stampClientIp,
} from './client-ip';
import { assertAuthConfig, authSecret, trustedProxyHeader } from './config';

const SECRET = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const getter = (headers: IncomingHttpHeaders) => (name: string) => {
  const v = headers[name];
  return typeof v === 'string' ? v : null;
};

describe('client address stamping', () => {
  it('takes the address from the socket and signs it', () => {
    const headers: IncomingHttpHeaders = {};
    stampClientIp(headers, '203.0.113.7', { secret: SECRET });
    expect(headers[CLIENT_IP_HEADER]).toBe('203.0.113.7');
    expect(readClientIp(getter(headers), SECRET)).toBe('203.0.113.7');
  });

  it('removes IPv4-mapped IPv6 notation', () => {
    const headers: IncomingHttpHeaders = {};
    stampClientIp(headers, '::ffff:203.0.113.7', { secret: SECRET });
    expect(readClientIp(getter(headers), SECRET)).toBe('203.0.113.7');
  });

  it('ignores X-Forwarded-For and every other header a client can send', () => {
    const headers: IncomingHttpHeaders = {
      'x-forwarded-for': '198.51.100.1',
      'x-real-ip': '198.51.100.2',
      forwarded: 'for=198.51.100.3',
      'cf-connecting-ip': '198.51.100.4',
    };
    stampClientIp(headers, '203.0.113.7', { secret: SECRET });
    expect(readClientIp(getter(headers), SECRET)).toBe('203.0.113.7');
  });

  it('a client-written stamp is thrown away, even a correctly shaped one', () => {
    const headers: IncomingHttpHeaders = {
      [CLIENT_IP_HEADER]: '198.51.100.1',
      [CLIENT_IP_PROOF_HEADER]: 'ab'.repeat(32),
    };
    stampClientIp(headers, '203.0.113.7', { secret: SECRET });
    expect(readClientIp(getter(headers), SECRET)).toBe('203.0.113.7');
  });

  it('without a socket address nothing is stamped, and the old headers are gone', () => {
    const headers: IncomingHttpHeaders = {
      [CLIENT_IP_HEADER]: '198.51.100.1',
      [CLIENT_IP_PROOF_HEADER]: 'x',
    };
    stampClientIp(headers, undefined, { secret: SECRET });
    expect(headers[CLIENT_IP_HEADER]).toBeUndefined();
    expect(headers[CLIENT_IP_PROOF_HEADER]).toBeUndefined();
    expect(readClientIp(getter(headers), SECRET)).toBeNull();
  });

  it('behind our proxy: reads exactly its one header, a single address', () => {
    const headers: IncomingHttpHeaders = {
      'cf-connecting-ip': '198.51.100.9',
      'x-forwarded-for': '1.2.3.4',
    };
    stampClientIp(headers, '10.0.0.1', { secret: SECRET, trustedHeader: 'cf-connecting-ip' });
    expect(readClientIp(getter(headers), SECRET)).toBe('198.51.100.9');
  });

  it('behind our proxy: a missing, malformed or chained header gives no address (one shared bucket)', () => {
    for (const value of [undefined, 'not-an-ip', '1.2.3.4, 5.6.7.8']) {
      const headers: IncomingHttpHeaders = value === undefined ? {} : { 'cf-connecting-ip': value };
      stampClientIp(headers, '10.0.0.1', { secret: SECRET, trustedHeader: 'cf-connecting-ip' });
      expect(readClientIp(getter(headers), SECRET), String(value)).toBeNull();
    }
  });

  it('rejects an address with a wrong proof, a missing proof or the proof of another address', () => {
    const stamped: IncomingHttpHeaders = {};
    stampClientIp(stamped, '203.0.113.7', { secret: SECRET });
    const proof = stamped[CLIENT_IP_PROOF_HEADER] as string;
    expect(readClientIp(getter(stamped), OTHER)).toBeNull();
    expect(readClientIp(getter({ [CLIENT_IP_HEADER]: '203.0.113.7' }), SECRET)).toBeNull();
    expect(
      readClientIp(
        getter({ [CLIENT_IP_HEADER]: '198.51.100.1', [CLIENT_IP_PROOF_HEADER]: proof }),
        SECRET,
      ),
    ).toBeNull();
    expect(
      readClientIp(
        getter({ [CLIENT_IP_HEADER]: '203.0.113.7', [CLIENT_IP_PROOF_HEADER]: 'zz' }),
        SECRET,
      ),
    ).toBeNull();
  });
});

describe('rate-limit buckets', () => {
  it('a spoofed X-Forwarded-For does not change the bucket', () => {
    const honest: IncomingHttpHeaders = {};
    const spoofed: IncomingHttpHeaders = { 'x-forwarded-for': '198.51.100.77' };
    stampClientIp(honest, '203.0.113.7', { secret: SECRET });
    stampClientIp(spoofed, '203.0.113.7', { secret: SECRET });
    const bucket = (h: IncomingHttpHeaders) => ipBucket(SECRET, readClientIp(getter(h), SECRET));
    expect(bucket(spoofed)).toBe(bucket(honest));
  });

  it('a spoofed x-durchschlag-client-ip falls into nobody’s bucket but the shared unknown one', () => {
    const forged: IncomingHttpHeaders = {
      [CLIENT_IP_HEADER]: '198.51.100.1',
      [CLIENT_IP_PROOF_HEADER]: 'ab'.repeat(32),
    };
    expect(ipBucket(SECRET, readClientIp(getter(forged), SECRET))).toBe(ipBucket(SECRET, null));
  });

  it('holds keyed hashes only: no address and no IP in the clear, different under another secret', () => {
    const e = emailBucket(SECRET, 'Anna@Example.test ');
    expect(e).toBe(emailBucket(SECRET, 'anna@example.test'));
    expect(e).not.toContain('anna');
    expect(e).not.toBe(emailBucket(OTHER, 'anna@example.test'));
    const i = ipBucket(SECRET, '203.0.113.7');
    expect(i).not.toContain('203');
    expect(i).not.toBe(ipBucket(OTHER, '203.0.113.7'));
    expect(i).not.toBe(e);
  });

  it('treats a whole IPv6 /64 as one client', () => {
    expect(ipBucketId('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(ipBucketId('2001:db8:1:2::1'));
    expect(ipBucketId('2001:db8:1:2::1')).not.toBe(ipBucketId('2001:db8:1:3::1'));
    expect(ipBucketId('203.0.113.7')).toBe('203.0.113.7');
    expect(ipBucketId(null)).toBe('unknown');
  });

  it('normalizeIp refuses what is not an address', () => {
    for (const bad of ['', 'abc', '999.1.1.1', '1.2.3.4:80', undefined]) {
      expect(normalizeIp(bad), String(bad)).toBeNull();
    }
  });
});

describe('configuration', () => {
  it('requires a secret of 32+ characters in production, and invents one in development', () => {
    expect(() => authSecret({ DEPLOY_ENV: 'production' })).toThrow(/RATE_LIMIT_SECRET is not set/);
    expect(() => authSecret({ RATE_LIMIT_SECRET: 'short' })).toThrow(/at least 32/);
    expect(authSecret({ RATE_LIMIT_SECRET: SECRET })).toBe(SECRET);
    expect(authSecret({})).toHaveLength(64);
    expect(authSecret({})).toBe(authSecret({}));
  });

  it('accepts one header name for TRUSTED_PROXY and never X-Forwarded-For', () => {
    expect(trustedProxyHeader({})).toBeUndefined();
    expect(trustedProxyHeader({ TRUSTED_PROXY: 'CF-Connecting-IP' })).toBe('cf-connecting-ip');
    expect(() => trustedProxyHeader({ TRUSTED_PROXY: 'X-Forwarded-For' })).toThrow(/forwarded/);
    expect(() => trustedProxyHeader({ TRUSTED_PROXY: 'a b' })).toThrow(/header name/);
    expect(() => {
      assertAuthConfig({ DEPLOY_ENV: 'production', RATE_LIMIT_SECRET: SECRET });
    }).not.toThrow();
  });
});
