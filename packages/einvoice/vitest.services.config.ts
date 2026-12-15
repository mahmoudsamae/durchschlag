import { defineConfig } from 'vitest/config';

// Tests against the real local stack (compose.yaml: kosit, mustang, gotenberg on 127.0.0.1). One file at a time:
// the target server has 1 OCPU and the services are sized for sequential work.
export default defineConfig({
  test: {
    include: ['src/**/*.services.test.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
