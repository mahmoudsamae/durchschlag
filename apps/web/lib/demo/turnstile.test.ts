import { createHash } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import {
  hasRealTurnstile,
  SITEVERIFY_URL,
  TEST_KEYS,
  turnstileConfig,
  type TurnstileConfig,
  verifyTurnstile,
} from './turnstile';

const real: TurnstileConfig = {
  siteKey: '0x4AAAAAAAsite',
  secret: '0x4AAAAAAAsecret',
  testKeys: false,
  hostname: 'demo.example.test',
};
const good = { success: true, 'error-codes': [], hostname: real.hostname, action: 'demo-start' };
const answering = (...bodies: unknown[]) => {
  const queue = [...bodies];
  return vi.fn<typeof fetch>(() => {
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next instanceof Error) return Promise.reject(next);
    if (next instanceof Response) return Promise.resolve(next.clone());
    return Promise.resolve(Response.json(next));
  });
};
/** The arguments as given: a default would turn a missing token into a good one. */
const verify = (fetchImpl: typeof fetch, ...given: [token?: unknown, config?: TurnstileConfig]) =>
  verifyTurnstile(
    given[1] ?? real,
    { token: given.length === 0 ? 'token' : given[0], ip: '192.0.2.1' },
    { fetch: fetchImpl, retryDelayMs: 0 },
  );

describe('verifyTurnstile', () => {
  it('asks Cloudflare with the secret and accepts only a confirmed token of our page', async () => {
    const f = answering(good);
    expect(await verify(f)).toEqual({
      ok: true,
      tokenHash: createHash('sha256').update('token').digest(),
    });
    const [url, init] = f.mock.calls[0] ?? [];
    expect(url).toBe(SITEVERIFY_URL);
    expect(JSON.parse(init?.body as string)).toMatchObject({
      secret: real.secret,
      response: 'token',
      remoteip: '192.0.2.1',
    });
  });

  it.each([undefined, null, '', 7, {}, 'x'.repeat(2049)])(
    'a missing or malformed token (%#) is refused without asking anybody',
    async (token) => {
      const f = answering(good);
      expect(await verify(f, token)).toEqual({ ok: false, reason: 'rejected' });
      expect(f).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['refused', { success: false, 'error-codes': ['invalid-input-response'] }],
    ['already used', { success: false, 'error-codes': ['timeout-or-duplicate'] }],
    ['another host', { ...good, hostname: 'evil.example' }],
    ['no host', { ...good, hostname: undefined }],
    ['another form of the site', { ...good, action: 'login' }],
  ])('%s: rejected, and not asked twice', async (_, answer) => {
    const f = answering(answer);
    expect(await verify(f)).toEqual({ ok: false, reason: 'rejected' });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['network error', new TypeError('fetch failed')],
    ['server error', new Response('x', { status: 503 })],
    ['too many requests', new Response('x', { status: 429 })],
    ['not JSON', new Response('<html>')],
    ['other JSON', { ok: 'yes' }],
    ['internal error', { success: false, 'error-codes': ['internal-error'] }],
  ])('%s: closed, after one retry with the same idempotency key', async (_, answer) => {
    const f = answering(answer);
    expect(await verify(f)).toEqual({ ok: false, reason: 'unavailable' });
    expect(f).toHaveBeenCalledTimes(2);
    const keys = f.mock.calls.map(
      ([, init]) =>
        (JSON.parse(init?.body as string) as { idempotency_key: string }).idempotency_key,
    );
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toBe(keys[0]);
  });

  it('a server that never answers: closed after the time limit', async () => {
    const hanging = vi.fn<typeof fetch>(
      (_, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('timeout', 'TimeoutError'));
          });
        }),
    );
    const result = await verifyTurnstile(
      real,
      { token: 'token', ip: null },
      { fetch: hanging, timeoutMs: 20, retryDelayMs: 0 },
    );
    expect(result).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('recovers when only the first attempt fails', async () => {
    expect((await verify(answering(new TypeError('fetch failed'), good))).ok).toBe(true);
  });
});

describe('turnstileConfig', () => {
  const production = {
    DEPLOY_ENV: 'production',
    TURNSTILE_SITE_KEY: real.siteKey,
    TURNSTILE_SECRET_KEY: real.secret,
    APP_BASE_URL: 'https://demo.example.test',
  };

  it('uses the published test keys in development when nothing is set', () => {
    expect(turnstileConfig({})).toMatchObject({ secret: TEST_KEYS.secretPasses, testKeys: true });
    expect(hasRealTurnstile({})).toBe(false);
  });

  it('takes the real keys and the host of our own address in production', () => {
    expect(turnstileConfig(production)).toEqual(real);
    expect(hasRealTurnstile(production)).toBe(true);
  });

  it.each([
    ['no keys', { TURNSTILE_SITE_KEY: undefined, TURNSTILE_SECRET_KEY: undefined }],
    ['no secret', { TURNSTILE_SECRET_KEY: undefined }],
    [
      'test keys',
      { TURNSTILE_SITE_KEY: TEST_KEYS.sitePasses, TURNSTILE_SECRET_KEY: TEST_KEYS.secretPasses },
    ],
    ['a test secret with a real site key', { TURNSTILE_SECRET_KEY: TEST_KEYS.secretPasses }],
    ['no own address', { APP_BASE_URL: undefined }],
  ])('production refuses to start: %s', (_, change) => {
    const env = { ...production, ...change };
    expect(() => turnstileConfig(env)).toThrow(/TURNSTILE|APP_BASE_URL/);
    expect(hasRealTurnstile(env)).toBe(false);
  });

  it('never puts a key into the error', () => {
    try {
      turnstileConfig({ ...production, TURNSTILE_SITE_KEY: '' });
    } catch (error) {
      expect(String(error)).not.toContain(real.secret);
    }
  });
});
