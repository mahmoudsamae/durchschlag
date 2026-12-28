import { defineConfig } from 'vitest/config';

// Tests that need the local stack (KoSIT, Gotenberg, Mustang, PostgreSQL). They use a throwaway database. Not part of `pnpm test`: `pnpm test:services`.
export default defineConfig({
  test: {
    include: ['lib/**/*.services.test.ts'],
    globalSetup: ['../../packages/db/src/test-support/global-setup.ts'],
  },
});
