import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';

import { assertBillingConfig, workerKey } from '@durchschlag/billing';
import { defaultStorageRoot } from '@durchschlag/storage';

// Worker settings come from the environment. Errors name the key, never the value (the database URL holds a password).

/** Settings of the AI tiers (ADR-0015). Off unless a key is present AND AI_ENABLED=1. */
export interface AiConfig {
  /** `AI_ENABLED`; only the value `1` switches the live provider on. */
  readonly enabled: string | undefined;
  /** From configuration, never from code. Both must exist in packages/ai prices.json, else AI stays off. */
  readonly smallModel: string;
  readonly largeModel: string;
  /** Characters of redacted document text per call; more goes to a person. */
  readonly maxInputChars: number;
  /** Hard cap on generated tokens per call. */
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
  /** Global cap per UTC day (`AI_DAILY_BUDGET_EUR`), in micro-euros. */
  readonly dailyBudgetMicros: number;
  /** Cap per tenant and UTC month (`AI_TENANT_MONTHLY_BUDGET_EUR`), in micro-euros. */
  readonly tenantMonthlyBudgetMicros: number;
  /**
   * `ANTHROPIC_API_KEY`. Defined NON-ENUMERABLE below: it is not copied by a spread, not printed by JSON.stringify and
   * not shown by console.log, so a config that is logged by mistake cannot leak it.
   */
  readonly apiKey: string | undefined;
}

export interface WorkerConfig {
  /** Connection of the role durchschlag_worker. */
  readonly databaseUrl: string;
  readonly workerId: string;
  /** Jobs that run at the same time in this process. */
  readonly concurrency: number;
  /** Pause between claims when the queue is empty. */
  readonly pollMs: number;
  readonly leaseSeconds: number;
  /** How long a shutdown waits for running jobs before it releases them. */
  readonly shutdownMs: number;
  /** Base of the retry backoff (see app.fail_job). */
  readonly retryBaseSeconds: number;
  /** Test hook of the `noop` handler: how long it takes. 0 = returns at once. */
  readonly noopDelayMs: number;
  /** Gotenberg on the internal network (compose.yaml); no authentication, never public. */
  readonly gotenbergUrl: string;
  /** Root of the file storage, shared with the web app (ADR-0013). */
  readonly storageDir: string;
  readonly ai: AiConfig;
  readonly mail: MailConfig;
  /** Stripe TEST key for the re-fetch of subscriptions (ADR-0019). Non-enumerable, like the AI key. */
  readonly stripeKey: string | undefined;
  /** `WORKER_HEARTBEAT_URL` (ADR-0022): called every minute. A secret, so non-enumerable as well. Unset: off. */
  readonly heartbeatUrl: string | undefined;
}

/** Mail of the outbox (ADR-0016). `sender: 'none'` = nothing is sent: nobody can sign in. */
export interface MailConfig {
  /** `EMAIL_SENDER`: `mailpit` (development) or unset. A real provider arrives with the deployment. */
  readonly sender: 'mailpit' | 'none';
  /** Mailpit's address (development only). */
  readonly mailpitUrl: string;
  /** Public address of the web app, no trailing slash: the links in the mails point there. */
  readonly baseUrl: string;
  readonly pollMs: number;
}

function integer(
  env: NodeJS.ProcessEnv,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be an integer between ${String(min)} and ${String(max)}`);
  }
  return value;
}

function decimal(
  env: NodeJS.ProcessEnv,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${key} must be a number between ${String(min)} and ${String(max)}`);
  }
  return value;
}

function httpUrl(env: NodeJS.ProcessEnv, key: string, fallback: string): string {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${key} must be an http(s) URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new Error(`${key} must be an http(s) URL`);
  return raw;
}

/** "1.50" euros → 1 500 000 micro-euros. Integer arithmetic on the digits: no floating point for money. */
function euroMicros(env: NodeJS.ProcessEnv, key: string, fallback: string): number {
  const raw = env[key];
  const text = raw === undefined || raw === '' ? fallback : raw;
  const m = /^(\d{1,6})(?:\.(\d{1,6}))?$/.exec(text);
  if (!m) throw new Error(`${key} must be an amount in euros, e.g. 2.50`);
  return Number(m[1]) * 1_000_000 + Number((m[2] ?? '').padEnd(6, '0'));
}

function aiConfig(env: NodeJS.ProcessEnv): AiConfig {
  const ai = {
    enabled: env['AI_ENABLED'],
    // Confirmed in the installed SDK's `Model` type (resources/messages/messages.d.ts line 3946) and priced in
    // packages/ai prices.json (a test compares both). Set AI_MODEL_SMALL / AI_MODEL_LARGE to change them.
    smallModel: env['AI_MODEL_SMALL'] ?? 'claude-haiku-5-5',
    largeModel: env['AI_MODEL_LARGE'] ?? 'claude-sonnet-5-5',
    maxInputChars: integer(env, 'AI_MAX_INPUT_CHARS', 40_000, 1_000, 200_000),
    maxOutputTokens: integer(env, 'AI_MAX_OUTPUT_TOKENS', 4_096, 256, 32_000),
    timeoutMs: integer(env, 'AI_TIMEOUT_MS', 30_000, 1_000, 300_000),
    dailyBudgetMicros: euroMicros(env, 'AI_DAILY_BUDGET_EUR', '2.00'),
    tenantMonthlyBudgetMicros: euroMicros(env, 'AI_TENANT_MONTHLY_BUDGET_EUR', '1.00'),
  };
  Object.defineProperty(ai, 'apiKey', {
    value: env['ANTHROPIC_API_KEY'] || undefined,
    enumerable: false,
  });
  return ai as AiConfig;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const databaseUrl = env['WORKER_DATABASE_URL'];
  if (!databaseUrl)
    throw new Error('WORKER_DATABASE_URL is not set (connection of the role durchschlag_worker)');
  const workerId =
    env['WORKER_ID'] ||
    `${hostname().slice(0, 40)}-${String(process.pid)}-${randomBytes(3).toString('hex')}`;
  if (workerId.length > 100) throw new Error('WORKER_ID must have at most 100 characters');
  assertBillingConfig(env);
  const config = {
    databaseUrl,
    workerId,
    concurrency: integer(env, 'WORKER_CONCURRENCY', 2, 1, 50),
    // Measured (docs/evidence.md, ADR-0013): a convert job takes about 0.1 s warm, 1.3 s with a cold converter.
    // The poll interval is what a person waits for on the upload screen; the lease is what a crash costs.
    pollMs: integer(env, 'WORKER_POLL_MS', 500, 10, 60_000),
    leaseSeconds: integer(env, 'WORKER_LEASE_SECONDS', 15, 1, 3600),
    shutdownMs: integer(env, 'WORKER_SHUTDOWN_MS', 20_000, 0, 600_000),
    retryBaseSeconds: decimal(env, 'WORKER_RETRY_BASE_SECONDS', 5, 0, 3600),
    noopDelayMs: integer(env, 'WORKER_NOOP_DELAY_MS', 0, 0, 3_600_000),
    gotenbergUrl: httpUrl(env, 'GOTENBERG_URL', 'http://127.0.0.1:3000'),
    storageDir: defaultStorageRoot(env),
    ai: aiConfig(env),
    mail: mailConfig(env),
  };
  Object.defineProperty(config, 'stripeKey', { value: workerKey(env), enumerable: false });
  Object.defineProperty(config, 'heartbeatUrl', { value: heartbeatUrl(env), enumerable: false });
  return config as WorkerConfig;
}

function heartbeatUrl(env: NodeJS.ProcessEnv): string | undefined {
  const raw = env['WORKER_HEARTBEAT_URL'];
  if (!raw) return undefined;
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  const local = url?.hostname === '127.0.0.1' || url?.hostname === 'localhost';
  if (url?.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    throw new Error('WORKER_HEARTBEAT_URL must be an https URL');
  return raw;
}

function mailConfig(env: NodeJS.ProcessEnv): MailConfig {
  const sender = env['EMAIL_SENDER'];
  if (sender !== undefined && sender !== '' && sender !== 'mailpit') {
    throw new Error('EMAIL_SENDER must be mailpit or unset');
  }
  const baseUrl = httpUrl(env, 'APP_BASE_URL', 'http://localhost:3001').replace(/\/+$/, '');
  if (env['NODE_ENV'] === 'production' && !baseUrl.startsWith('https://')) {
    throw new Error('APP_BASE_URL must be an https URL in production');
  }
  return {
    sender: sender === 'mailpit' ? 'mailpit' : 'none',
    mailpitUrl: httpUrl(env, 'MAILPIT_URL', 'http://127.0.0.1:8025'),
    baseUrl,
    pollMs: integer(env, 'MAIL_POLL_MS', 1000, 100, 60_000),
  };
}
