import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

import { assertPipelineConfig } from './lib/pipeline/mode';

// Refuses `next build` and `next start` when the browser-test pipeline seam is switched on in production.
assertPipelineConfig(process.env);

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@durchschlag/ui'],
  // The e-invoice library reads files and spawns processes in some code paths: Node's require, not the bundler.
  serverExternalPackages: ['@e-invoice-eu/core'],
};

// Links i18n/request.ts (locale from a cookie, ADR-0010).
export default createNextIntlPlugin('./i18n/request.ts')(config);
