import { defineConfig } from 'vitest/config';

// Unit tests only. The browser tests in e2e/ run with Playwright (`pnpm test:e2e`) against a production build.
export default defineConfig({
  test: {
    include: [
      'app/**/*.test.ts',
      'i18n/**/*.test.ts',
      'lib/**/*.test.ts',
      'content/**/*.test.ts',
      'scripts/**/*.test.ts',
    ],
    // Need the local stack: vitest.services.config.ts. Need PostgreSQL: vitest.db.config.ts.
    exclude: ['**/*.services.test.ts', '**/*.db.test.ts', '**/node_modules/**'],
  },
});
