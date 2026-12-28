import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertBillingConfig } from '@durchschlag/billing';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

import { assertUploadConfig } from './lib/intake/config';
import { assertPipelineConfig } from './lib/pipeline/mode';

// Local runs read the root .env (DATABASE_URL, FILE_URL_SECRET, DURCHSCHLAG_UPLOADS), like packages/db does.
// Variables already set in the environment win; a deployment sets them there and has no such file.
const ROOT_ENV = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(ROOT_ENV)) process.loadEnvFile(ROOT_ENV);

// The PDF.js worker is served from our own origin (/pdfjs/pdf.worker.min.mjs, ADR-0010). The copy in public/ is
// gitignored, and scripts/copy-pdf-worker.mjs makes it for `pnpm dev` and `pnpm build` only: `next dev` started
// directly had no worker, the viewer answered "Das Original konnte nicht angezeigt werden" and nothing was drawn
// (found in session 7.2; docs/evidence.md). Every start of the app through this config now makes sure it exists.
const WORKER_TARGET = fileURLToPath(new URL('./public/pdfjs/pdf.worker.min.mjs', import.meta.url));
if (!existsSync(WORKER_TARGET)) {
  const source = join(
    dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')),
    'build',
    'pdf.worker.min.mjs',
  );
  mkdirSync(dirname(WORKER_TARGET), { recursive: true });
  copyFileSync(source, WORKER_TARGET);
}

// Refuses `next build` and `next start` when the browser-test pipeline seam is switched on in production, and when
// uploads are switched on without FILE_URL_SECRET.
assertPipelineConfig(process.env);
assertUploadConfig(process.env);
// Refuses a Stripe key that is not a test key (ADR-0019).
assertBillingConfig(process.env);

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@durchschlag/ui'],
  // The e-invoice library reads files and spawns processes in some code paths: Node's require, not the bundler.
  // pg loads optional native bindings at runtime; it stays a plain Node require as well.
  serverExternalPackages: ['@e-invoice-eu/core', 'pg'],
  /** The pages of the old demo with its one shared company (before ADR-0006). */
  redirects() {
    return Promise.resolve(
      ['/demo/review/:path*', '/demo/upload'].map((source) => ({
        source,
        destination: '/demo',
        permanent: false,
      })),
    );
  },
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
