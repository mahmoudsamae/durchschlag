import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';

// Worker settings come from the environment. Errors name the key, never the value (the database URL holds a password).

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

export function readConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const databaseUrl = env['WORKER_DATABASE_URL'];
  if (!databaseUrl)
    throw new Error('WORKER_DATABASE_URL is not set (connection of the role durchschlag_worker)');
  const workerId =
    env['WORKER_ID'] ||
    `${hostname().slice(0, 40)}-${String(process.pid)}-${randomBytes(3).toString('hex')}`;
  if (workerId.length > 100) throw new Error('WORKER_ID must have at most 100 characters');
  return {
    databaseUrl,
    workerId,
    concurrency: integer(env, 'WORKER_CONCURRENCY', 2, 1, 50),
    pollMs: integer(env, 'WORKER_POLL_MS', 1000, 10, 60_000),
    leaseSeconds: integer(env, 'WORKER_LEASE_SECONDS', 30, 1, 3600),
    shutdownMs: integer(env, 'WORKER_SHUTDOWN_MS', 20_000, 0, 600_000),
    retryBaseSeconds: decimal(env, 'WORKER_RETRY_BASE_SECONDS', 5, 0, 3600),
    noopDelayMs: integer(env, 'WORKER_NOOP_DELAY_MS', 0, 0, 3_600_000),
  };
}
