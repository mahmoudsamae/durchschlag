import { defineConfig, devices } from '@playwright/test';

// Browser tests against the production build (`pnpm build` first). Chromium only: the goal is accessibility
// and keyboard behaviour of our components, not a cross-browser matrix (ADR-0010).
const PORT = 3100;

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  fullyParallel: true,
  // Every worker is a Chromium plus PDF.js; more than two at once overloaded a 4-core laptop (it shut down).
  ...(process.env['CI'] ? {} : { workers: 2 }),
  forbidOnly: Boolean(process.env['CI']),
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? [['list'], ['github']] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${String(PORT)}`,
    trace: 'retain-on-failure',
    // German users in Germany: dates are typed as 14.12.2026, and no time zone may shift a day.
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    // Functional specs test behaviour, not animation: reduced motion for all of them. visual.spec.ts turns
    // motion back on for the animations that must play and for the screenshots.
    reducedMotion: 'reduce',
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'mobile',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: {
    command: `pnpm exec next start --hostname 127.0.0.1 --port ${String(PORT)}`,
    url: `http://127.0.0.1:${String(PORT)}/styleguide`,
    // Always a fresh server: a reused one may be an old build or lack the fake-pipeline seam below.
    reuseExistingServer: false,
    // Browser tests pick the outcome of "Prüfen" with a cookie (lib/pipeline/mode.ts); never set in production.
    env: { DURCHSCHLAG_FAKE_PIPELINE: '1' },
    timeout: 60_000,
  },
});
