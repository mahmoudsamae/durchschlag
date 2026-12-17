import { defineConfig } from 'vitest/config';

// Tests of the upload use case against a real PostgreSQL. They reuse the throwaway-database setup of packages/db
// (create, migrate with the real migrations, drop), like apps/worker. Part of `pnpm test`.
export default defineConfig({
  test: {
    include: ['lib/**/*.db.test.ts'],
    globalSetup: ['../../packages/db/src/test-support/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
