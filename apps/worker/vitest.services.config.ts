import { defineConfig } from 'vitest/config';

// Tests that need the real Gotenberg (compose.yaml). Not part of `pnpm test`: `pnpm test:services`, run by the
// services CI workflow. No database: they test the conversion step on its own.
export default defineConfig({
  test: {
    include: ['src/**/*.services.test.ts'],
  },
});
