import { createHash, randomUUID } from 'node:crypto';

import { z } from 'zod';

// Cloudflare Turnstile, the server side (ADR-0006). A token from the browser means nothing until Cloudflare has
// confirmed it here. Every doubt (no token, refused, wrong host, no answer, an answer we cannot read) means: no
// sandbox. https://developers.cloudflare.com/turnstile/get-started/server-side-validation/

export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
/** Names the widget. Cloudflare returns it, so a token of another form of the site does not open a sandbox. */
export const TURNSTILE_ACTION = 'demo-start';
const TOKEN_MAX = 2048;
const ATTEMPTS = 2;

/**
 * Cloudflare's published test keys (https://developers.cloudflare.com/turnstile/troubleshooting/testing/). They are
 * no secrets and work without an account: development and CI use them, production refuses them.
 */
export const TEST_KEYS = {
  sitePasses: '1x00000000000000000000AA',
  siteBlocks: '2x00000000000000000000AB',
  secretPasses: '1x0000000000000000000000000000000AA',
  secretFails: '2x0000000000000000000000000000000AA',
  secretSpent: '3x0000000000000000000000000000000AA',
} as const;
const isTestKey = (key: string): boolean => /^[123]x0{10}/.test(key);

type Env = Readonly<Record<string, string | undefined>>;

export interface TurnstileConfig {
  readonly siteKey: string;
  readonly secret: string;
  /** Test keys answer with a fixed token, host and no action, so those cannot be compared. */
  readonly testKeys: boolean;
  /** The host our pages run on, from APP_BASE_URL. Null: not compared (test keys only). */
  readonly hostname: string | null;
}

/** Errors name the setting, never its value. */
export function turnstileConfig(env: Env = process.env): TurnstileConfig {
  const production = env['DEPLOY_ENV'] === 'production';
  const siteKey = env['TURNSTILE_SITE_KEY'] ?? '';
  const secret = env['TURNSTILE_SECRET_KEY'] ?? '';
  if (siteKey === '' && secret === '' && !production) {
    return {
      siteKey: TEST_KEYS.sitePasses,
      secret: TEST_KEYS.secretPasses,
      testKeys: true,
      hostname: null,
    };
  }
  if (siteKey === '' || secret === '') {
    throw new Error('TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY must both be set');
  }
  if (isTestKey(siteKey) !== isTestKey(secret)) {
    throw new Error('TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY: one is a test key, one is not');
  }
  const testKeys = isTestKey(secret);
  if (testKeys) {
    if (production) {
      throw new Error('TURNSTILE_SECRET_KEY is a test key: not allowed with DEPLOY_ENV=production');
    }
    return { siteKey, secret, testKeys, hostname: null };
  }
  const base = env['APP_BASE_URL'] ?? '';
  if (!URL.canParse(base)) throw new Error('APP_BASE_URL is needed to check the Turnstile answer');
  return { siteKey, secret, testKeys, hostname: new URL(base).hostname };
}

/** Real keys are configured: what production needs before anybody may upload (lib/intake/config.ts). */
export function hasRealTurnstile(env: Env): boolean {
  try {
    return !turnstileConfig(env).testKeys;
  } catch {
    return false;
  }
}

const AnswerSchema = z.object({
  success: z.boolean(),
  'error-codes': z.array(z.string()).default([]),
  hostname: z.string().optional(),
  action: z.string().optional(),
});

export type Verified =
  | { readonly ok: true; readonly tokenHash: Buffer }
  /** `rejected`: Cloudflare (or our comparison) said no. `unavailable`: nobody could say yes. */
  | { readonly ok: false; readonly reason: 'rejected' | 'unavailable' };

export interface VerifyOptions {
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly retryDelayMs?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One answer, or null when there was none to trust (network, timeout, 429, 5xx, not the agreed JSON). */
async function ask(
  body: Record<string, string>,
  options: Required<Pick<VerifyOptions, 'fetch' | 'timeoutMs'>>,
): Promise<z.infer<typeof AnswerSchema> | null> {
  try {
    const response = await options.fetch(SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    if (response.status === 429 || response.status >= 500) return null;
    const answer = AnswerSchema.safeParse(await response.json());
    if (!answer.success || answer.data['error-codes'].includes('internal-error')) return null;
    return answer.data;
  } catch {
    return null;
  }
}

export async function verifyTurnstile(
  config: TurnstileConfig,
  input: { readonly token: unknown; readonly ip: string | null },
  options: VerifyOptions = {},
): Promise<Verified> {
  const { token } = input;
  if (typeof token !== 'string' || token.length === 0 || token.length > TOKEN_MAX) {
    return { ok: false, reason: 'rejected' };
  }
  const body = {
    secret: config.secret,
    response: token,
    ...(input.ip ? { remoteip: input.ip } : {}),
    // The same key on the retry: Cloudflare then repeats its answer instead of calling the token spent.
    idempotency_key: randomUUID(),
  };
  const settings = { fetch: options.fetch ?? fetch, timeoutMs: options.timeoutMs ?? 5_000 };
  let answer: Awaited<ReturnType<typeof ask>> = null;
  for (let attempt = 1; attempt <= ATTEMPTS && answer === null; attempt += 1) {
    if (attempt > 1) await sleep(options.retryDelayMs ?? 300);
    answer = await ask(body, settings);
  }
  if (answer === null) return { ok: false, reason: 'unavailable' };
  if (!answer.success) return { ok: false, reason: 'rejected' };
  if (!config.testKeys) {
    if (answer.hostname !== config.hostname || answer.action !== TURNSTILE_ACTION) {
      return { ok: false, reason: 'rejected' };
    }
  }
  // What the database remembers, so a token opens one sandbox (Cloudflare's own check is best effort). The test keys
  // always hand out the same token: there it gets a random part, or development would have one sandbox per hour.
  const hash = createHash('sha256').update(token);
  if (config.testKeys) hash.update(randomUUID());
  return { ok: true, tokenHash: hash.digest() };
}
