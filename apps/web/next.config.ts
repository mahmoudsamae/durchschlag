import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@durchschlag/ui'],
};

// Links i18n/request.ts (locale from a cookie, ADR-0010).
export default createNextIntlPlugin('./i18n/request.ts')(config);
