import { defineConfig } from 'vitest/config';

// The worker tests run against a real PostgreSQL. They reuse the throwaway-database setup of packages/db (create,
// migrate with the real migrations, drop), so the roles, policies and queue functions under test are the real ones.
// Files run one after another: the queue is global to the database.
export default defineConfig({
  test: {
    globalSetup: ['../../packages/db/src/test-support/global-setup.ts'],
    // Need the real Gotenberg: vitest.services.config.ts (`pnpm test:services`).
    exclude: ['**/*.services.test.ts', '**/node_modules/**', '**/dist/**'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
