import { defineConfig } from 'vitest/config';

// Coverage gate of packages/core (prompt 03: at least 95 % of lines). `pnpm test` runs with --coverage, so the
// threshold fails CI when it is missed. Test files and test support are not production code.
export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/test-fixtures.ts'],
      reporter: ['text', 'json-summary'],
      thresholds: { lines: 95 },
    },
  },
});
