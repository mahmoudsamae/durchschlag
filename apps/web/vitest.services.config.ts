import { defineConfig } from 'vitest/config';

// Tests that need the local stack (KoSIT, Gotenberg, Mustang). Not part of `pnpm test`: `pnpm test:services`.
export default defineConfig({
  test: {
    include: ['lib/**/*.services.test.ts'],
  },
});
