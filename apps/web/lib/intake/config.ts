import { fileUrlSecret } from './signing';

// Feature flag of the upload (ADR-0013). Uploads stay off in production until the abuse limits of session 8 exist
// (security T7): DURCHSCHLAG_UPLOADS=1 together with DEPLOY_ENV=production refuses to start (next.config.ts), and
// is ignored by the routes as a second lock. With uploads on, FILE_URL_SECRET must be set.

export const UPLOADS_ENV = 'DURCHSCHLAG_UPLOADS';

type Env = Readonly<Record<string, string | undefined>>;

const requested = (env: Env): boolean => env[UPLOADS_ENV] === '1';
const production = (env: Env): boolean => env['DEPLOY_ENV'] === 'production';

export const uploadsEnabled = (env: Env): boolean => requested(env) && !production(env);

export function assertUploadConfig(env: Env): void {
  if (!requested(env)) return;
  if (production(env)) {
    throw new Error(
      `${UPLOADS_ENV}=1 is not allowed with DEPLOY_ENV=production yet: refusing to start.`,
    );
  }
  fileUrlSecret(env);
}
