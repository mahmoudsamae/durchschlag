import { defineConfig } from 'vitest/config';

// Unit tests: no network. Every HTTP call is mocked; the tests against the real services (KoSIT, Mustang wrapper,
// Gotenberg) are *.services.test.ts and run with `pnpm test:services` (vitest.services.config.ts).
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/**/*.services.test.ts'],
  },
});
