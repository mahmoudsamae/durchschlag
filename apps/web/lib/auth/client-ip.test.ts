import { describe, expect, it } from 'vitest';

import { emailBucket, ipBucket } from './buckets';
import { ipBucketId, normalizeIp, readClientIp } from './client-ip';
import { assertAuthConfig, authSecret, trustedProxyHeader } from './config';

const SECRET = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const headersOf = (values: Record<string, string>) => (name: string) =>
  values[name.toLowerCase()] ?? null;

describe('client address', () => {
  it('without TRUSTED_PROXY there is no client address: X-Forwarded-For, CF-Connecting-IP and the rest are ignored', () => {
    const get = headersOf({
      'x-forwarded-for': '198.51.100.1',
      'cf-connecting-ip': '198.51.100.2',
      'x-real-ip': '198.51.100.3',
      forwarded: 'for=198.51.100.4',
      'x-durchschlag-client-ip': '198.51.100.5',
    });
    expect(readClientIp(get, {})).toBeNull();
    expect(readClientIp(get, { TRUSTED_PROXY: '' })).toBeNull();
  });

  it('with TRUSTED_PROXY it reads exactly that header, and no other', () => {
    const get = headersOf({
      'cf-connecting-ip': '203.0.113.7',
      'x-forwarded-for': '198.51.100.1',
      'x-real-ip': '198.51.100.3',
    });
    expect(readClientIp(get, { TRUSTED_PROXY: 'CF-Connecting-IP' })).toBe('203.0.113.7');
    expect(readClientIp(get, { TRUSTED_PROXY: 'x-real-ip' })).toBe('198.51.100.3');
    expect(
      readClientIp(headersOf({ 'x-forwarded-for': '198.51.100.1' }), {
        TRUSTED_PROXY: 'cf-connecting-ip',
      }),
    ).toBeNull();
  });

  it('a missing, malformed or chained value gives no address', () => {
    for (const value of [
      undefined,
      '',
      'not-an-ip',
      '1.2.3.4:80',
      '1.2.3.4, 5.6.7.8',
      '999.1.1.1',
    ]) {
      const get = headersOf(value === undefined ? {} : { 'cf-connecting-ip': value });
      expect(readClientIp(get, { TRUSTED_PROXY: 'cf-connecting-ip' }), String(value)).toBeNull();
    }
  });

  it('removes IPv4-mapped IPv6 notation', () => {
    expect(
      readClientIp(headersOf({ 'cf-connecting-ip': '::ffff:203.0.113.7' }), {
        TRUSTED_PROXY: 'cf-connecting-ip',
      }),
    ).toBe('203.0.113.7');
  });

  it('normalizeIp refuses what is not an address', () => {
    for (const bad of ['', 'abc', '999.1.1.1', '1.2.3.4:80', undefined])
      expect(normalizeIp(bad), String(bad)).toBeNull();
  });
});

describe('rate-limit buckets', () => {
  it('a spoofed X-Forwarded-For or CF-Connecting-IP does not change the bucket while TRUSTED_PROXY is unset', () => {
    const honest = headersOf({});
    const spoofed = headersOf({
      'x-forwarded-for': '198.51.100.77',
      'cf-connecting-ip': '198.51.100.88',
    });
    const bucket = (get: (n: string) => string | null) => ipBucket(SECRET, readClientIp(get, {}));
    expect(bucket(spoofed)).toBe(bucket(honest));
    expect(bucket(spoofed)).toBe(ipBucket(SECRET, null));
  });

  it('a spoofed X-Forwarded-For does not change the bucket while another header is trusted', () => {
    const env = { TRUSTED_PROXY: 'cf-connecting-ip' };
    const a = headersOf({ 'cf-connecting-ip': '203.0.113.7' });
    const b = headersOf({ 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.77' });
    expect(ipBucket(SECRET, readClientIp(a, env))).toBe(ipBucket(SECRET, readClientIp(b, env)));
  });

  it('without an address everyone shares one "local" bucket', () => {
    expect(ipBucketId(null)).toBe('local');
    expect(ipBucket(SECRET, null)).toBe(ipBucket(SECRET, null));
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
  });

  it('the server refuses to start in production without TRUSTED_PROXY or without a secret; development needs neither', () => {
    const production = { DEPLOY_ENV: 'production', RATE_LIMIT_SECRET: SECRET };
    expect(() => {
      assertAuthConfig(production);
    }).toThrow(/TRUSTED_PROXY is not set/);
    expect(() => {
      assertAuthConfig({ ...production, TRUSTED_PROXY: '' });
    }).toThrow(/TRUSTED_PROXY is not set/);
    expect(() => {
      assertAuthConfig({ DEPLOY_ENV: 'production', TRUSTED_PROXY: 'cf-connecting-ip' });
    }).toThrow(/RATE_LIMIT_SECRET is not set/);
    expect(() => {
      assertAuthConfig({ ...production, TRUSTED_PROXY: 'cf-connecting-ip' });
    }).not.toThrow();
    expect(() => {
      assertAuthConfig({});
    }).not.toThrow();
    // `next start` on a developer machine (NODE_ENV=production, no DEPLOY_ENV) is development for this purpose.
    expect(() => {
      assertAuthConfig({ NODE_ENV: 'production' });
    }).not.toThrow();
  });
});
