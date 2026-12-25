import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { appBaseUrl, assertBillingConfig, testKey, webhookSecret, workerKey } from './config.js';

// Built at run time, so no string in the repository looks like a live key to a secret scanner.
const LIVE = ['sk', 'live', 'x'.repeat(24)].join('_');
const LIVE_RESTRICTED = ['rk', 'live', 'x'.repeat(24)].join('_');

describe('test mode is enforced', () => {
  it.each(['STRIPE_SECRET_KEY', 'STRIPE_WORKER_KEY', 'STRIPE_SETUP_KEY'] as const)(
    '%s: refuses live keys and anything that is not a test key, and never quotes the value',
    (name) => {
      for (const value of [LIVE, LIVE_RESTRICTED, 'pk_test_abc', 'sk_test_', ' sk_test_abc', 'x']) {
        let message = '';
        try {
          assertBillingConfig({ [name]: value });
        } catch (error) {
          message = String(error);
        }
        expect(message, value.slice(0, 8)).toContain(name);
        if (value.length > 8) expect(message).not.toContain(value);
      }
      expect(testKey({ [name]: 'sk_test_abc' }, name)).toBe('sk_test_abc');
      expect(testKey({ [name]: 'rk_test_abc' }, name)).toBe('rk_test_abc');
    },
  );

  it('without keys billing is off and the program starts', () => {
    expect(() => {
      assertBillingConfig({});
    }).not.toThrow();
    expect(testKey({ STRIPE_SECRET_KEY: '' }, 'STRIPE_SECRET_KEY')).toBeUndefined();
  });

  it('a webhook secret must look like one', () => {
    expect(webhookSecret({ STRIPE_WEBHOOK_SECRET: 'whsec_abc123' })).toBe('whsec_abc123');
    expect(webhookSecret({})).toBeUndefined();
    expect(() => webhookSecret({ STRIPE_WEBHOOK_SECRET: LIVE })).toThrow('STRIPE_WEBHOOK_SECRET');
  });

  it('the worker prefers its own read-only key', () => {
    const both = { STRIPE_WORKER_KEY: 'rk_test_w', STRIPE_SECRET_KEY: 'rk_test_a' };
    expect(workerKey(both)).toBe('rk_test_w');
    expect(workerKey({ STRIPE_SECRET_KEY: 'rk_test_a' })).toBe('rk_test_a');
    expect(workerKey({})).toBeUndefined();
  });

  it('the setup script refuses a live key before it calls anybody', () => {
    const cli = fileURLToPath(new URL('../dist/setup-cli.js', import.meta.url));
    expect(existsSync(cli), 'built by `pnpm test`').toBe(true);
    // A variable that is set wins over the root .env (process.loadEnvFile never overwrites).
    const run = spawnSync(process.execPath, [cli], {
      encoding: 'utf8',
      env: { ...process.env, STRIPE_SETUP_KEY: LIVE },
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('STRIPE_SETUP_KEY must be a Stripe TEST key');
    expect(run.stderr).not.toContain(LIVE);
  });
});

describe('appBaseUrl', () => {
  it('comes from the configuration, without a trailing slash', () => {
    expect(appBaseUrl({ APP_BASE_URL: 'https://app.example.test/' })).toBe(
      'https://app.example.test',
    );
    expect(appBaseUrl({})).toBe('http://localhost:3001');
    expect(() => appBaseUrl({ APP_BASE_URL: 'javascript:alert(1)' })).toThrow('APP_BASE_URL');
    expect(() => appBaseUrl({ APP_BASE_URL: 'http://a.test', DEPLOY_ENV: 'production' })).toThrow(
      'https',
    );
  });
});
