import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

import { assertAuthConfig } from './lib/auth/config';
import { assertUploadConfig } from './lib/intake/config';
import { assertPipelineConfig } from './lib/pipeline/mode';

// Local runs read the root .env (DATABASE_URL, FILE_URL_SECRET, DURCHSCHLAG_UPLOADS), like packages/db does.
// Variables already set in the environment win; a deployment sets them there and has no such file.
const ROOT_ENV = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(ROOT_ENV)) process.loadEnvFile(ROOT_ENV);

// Refuses `next build` and `next start` when the browser-test pipeline seam is switched on in production, and when
// uploads are switched on in production (session 8 adds the abuse limits) or without FILE_URL_SECRET.
assertPipelineConfig(process.env);
assertUploadConfig(process.env);
// Sign-in settings (RATE_LIMIT_SECRET, TRUSTED_PROXY): a broken value stops the build and the start in production.
if (process.env['DEPLOY_ENV'] === 'production') assertAuthConfig(process.env);

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@durchschlag/ui'],
  // The e-invoice library reads files and spawns processes in some code paths: Node's require, not the bundler.
  // pg loads optional native bindings at runtime; it stays a plain Node require as well.
  serverExternalPackages: ['@e-invoice-eu/core', 'pg'],
  // Pages whose URL carries a secret (a sign-in or invitation link): the secret must not travel in a Referer header,
  // and the page must not be cached. Mail scanners open links without a click on the button (ADR-0016).
  headers() {
    const sensitive = [
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'Cache-Control', value: 'no-store' },
      { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
    ];
    return Promise.resolve([
      { source: '/login/confirm', headers: sensitive },
      { source: '/invite', headers: sensitive },
    ]);
  },
};

// Links i18n/request.ts (locale from a cookie, ADR-0010).
export default createNextIntlPlugin('./i18n/request.ts')(config);
