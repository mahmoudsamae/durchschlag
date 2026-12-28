import { hasRealTurnstile } from '../demo/turnstile';
import { fileUrlSecret } from './signing';

// Feature flag of the upload (ADR-0013). With uploads on, FILE_URL_SECRET must be set. In production only demo sandboxes
// may upload, because only they have the abuse limits of ADR-0006, and only while real Turnstile keys guard the start
// (security T7). Real companies stay locked there until the deployment of session 9.

export const UPLOADS_ENV = 'DURCHSCHLAG_UPLOADS';

type Env = Readonly<Record<string, string | undefined>>;

const requested = (env: Env): boolean => env[UPLOADS_ENV] === '1';
const production = (env: Env): boolean => env['DEPLOY_ENV'] === 'production';

/** The switch is on at all. Enough to answer 404 early; whether THIS session may upload is `uploadsEnabled`. */
export const uploadsRequested = requested;

export function uploadsEnabled(env: Env, kind: 'user' | 'demo'): boolean {
  if (!requested(env)) return false;
  return !production(env) || (kind === 'demo' && hasRealTurnstile(env));
}

export function assertUploadConfig(env: Env): void {
  if (!requested(env)) return;
  fileUrlSecret(env);
}
