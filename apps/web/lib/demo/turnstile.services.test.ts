import { describe, expect, it } from 'vitest';

import { TEST_KEYS, verifyTurnstile } from './turnstile';

// The real endpoint of Cloudflare with their published test secrets (they are public, no account behind them). In
// `test:services` only: `pnpm test` must not depend on somebody else's network.
const DUMMY = 'XXXX.DUMMY.TOKEN.XXXX';
const verify = (secret: string, token: unknown = DUMMY) =>
  verifyTurnstile(
    { siteKey: TEST_KEYS.sitePasses, secret, testKeys: true, hostname: null },
    { token, ip: null },
  );

describe('siteverify, live', () => {
  it('the always-pass secret confirms the token', async () => {
    expect((await verify(TEST_KEYS.secretPasses)).ok).toBe(true);
  });
  it('the always-fail secret refuses it', async () => {
    expect(await verify(TEST_KEYS.secretFails)).toEqual({ ok: false, reason: 'rejected' });
  });
  it('the "already spent" secret refuses it', async () => {
    expect(await verify(TEST_KEYS.secretSpent)).toEqual({ ok: false, reason: 'rejected' });
  });
});
