import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { testKey } from './config.js';
import { setupStripe } from './setup.js';
import { createStripe } from './stripe.js';

// `pnpm --filter @durchschlag/billing stripe:setup`: run by a person, once per Stripe test account (again is fine).
// Uses STRIPE_SETUP_KEY, or STRIPE_SECRET_KEY when it may do as much. Refuses anything but a test key.

const ROOT_ENV = fileURLToPath(new URL('../../../.env', import.meta.url));
try {
  if (existsSync(ROOT_ENV)) process.loadEnvFile(ROOT_ENV);
  const key = testKey(process.env, 'STRIPE_SETUP_KEY') ?? testKey(process.env, 'STRIPE_SECRET_KEY');
  if (!key) throw new Error('STRIPE_SETUP_KEY is not set');
  const report = await setupStripe(createStripe(key));
  console.log(`product: ${report.product}, price: ${report.price}, portal: ${report.portal}`);
} catch (error) {
  // Stripe's message names a missing permission; it never contains the whole key.
  console.error(error instanceof Error ? error.message : 'setup failed');
  process.exitCode = 1;
}
