// Stripe settings (ADR-0019). Test mode is enforced here: a key that is not a test key stops the program, whichever
// of the two apps or the setup script reads it. Errors name the variable, never the value.

type Env = Readonly<Record<string, string | undefined>>;

const KEY_VARIABLES = ['STRIPE_SECRET_KEY', 'STRIPE_WORKER_KEY', 'STRIPE_SETUP_KEY'] as const;
type KeyVariable = (typeof KEY_VARIABLES)[number];

/** The key of a variable, undefined when it is not set. Throws for anything but a secret or restricted TEST key. */
export function testKey(env: Env, name: KeyVariable): string | undefined {
  const value = env[name];
  if (value === undefined || value === '') return undefined;
  if (!/^(sk|rk)_test_[A-Za-z0-9_]+$/.test(value)) {
    throw new Error(
      `${name} must be a Stripe TEST key (sk_test_... or rk_test_...): this project never runs in live mode`,
    );
  }
  return value;
}

/**
 * The signing secret of the webhook. Its format is the same in test and live mode, so a live secret cannot be told
 * apart here: live events are refused one by one instead (`livemode`, see webhook.ts).
 */
export function webhookSecret(env: Env): string | undefined {
  const value = env['STRIPE_WEBHOOK_SECRET'];
  if (value === undefined || value === '') return undefined;
  if (!/^whsec_[A-Za-z0-9_+/=-]+$/.test(value)) {
    throw new Error('STRIPE_WEBHOOK_SECRET must be a webhook signing secret (whsec_...)');
  }
  return value;
}

/** The worker only reads: its own restricted key if there is one, else the key of the web app. */
export const workerKey = (env: Env): string | undefined =>
  testKey(env, 'STRIPE_WORKER_KEY') ?? testKey(env, 'STRIPE_SECRET_KEY');

/** Public address of the web app, no trailing slash. Return URLs are built from it, never from a request. */
export function appBaseUrl(env: Env): string {
  const raw = env['APP_BASE_URL'];
  let url: URL | undefined;
  try {
    url = new URL(raw === undefined || raw === '' ? 'http://localhost:3001' : raw);
  } catch {
    // reported below
  }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:'))
    throw new Error('APP_BASE_URL must be an http(s) URL');
  if (env['DEPLOY_ENV'] === 'production' && url.protocol !== 'https:')
    throw new Error('APP_BASE_URL must be an https URL in production');
  return url.href.replace(/\/+$/, '');
}

/** Called when the web app and the worker start. Without keys billing is switched off, which is fine. */
export function assertBillingConfig(env: Env): void {
  for (const name of KEY_VARIABLES) testKey(env, name);
  webhookSecret(env);
  if (testKey(env, 'STRIPE_SECRET_KEY') !== undefined) appBaseUrl(env);
}
