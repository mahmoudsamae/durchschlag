import { defineConfig } from 'vitest/config';

// The database tests run against a real PostgreSQL (see README.md). Files run one after another: they share one
// throwaway database, and serial runs keep the order of events readable when a policy test fails.
export default defineConfig({
  test: {
    globalSetup: ['./src/test-support/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
