// Runs once when the Next.js server starts (Node.js runtime only). It only loads the e-invoice code, so the
// first X-ray or "Prüfen" after a deploy does not pay for loading it: no request handling, no I/O of our own.
// @e-invoice-eu/core (inside @durchschlag/einvoice) is in serverExternalPackages, so it is loaded through
// Node's module cache, which the route handlers share. docs/evidence.md has the measurement.
export async function register(): Promise<void> {
  if (process.env['NEXT_RUNTIME'] !== 'nodejs') return;
  // Sign-in settings (ADR-0016): with DEPLOY_ENV=production a missing RATE_LIMIT_SECRET or TRUSTED_PROXY stops the
  // server here, before it answers a request. Not in next.config.ts: a Docker build has no runtime settings.
  // Imported here, not at the top: the file is also compiled for the Edge runtime, which has no node:crypto.
  const { assertAuthConfig } = await import('./lib/auth/config');
  assertAuthConfig(process.env);
  // The bot check of the demo (ADR-0006): production needs real Turnstile keys, never the published test keys.
  const { turnstileConfig } = await import('./lib/demo/turnstile');
  turnstileConfig(process.env);
  // Stripe in test mode only (ADR-0019): any other key stops the server here.
  const { assertBillingConfig } = await import('@durchschlag/billing');
  assertBillingConfig(process.env);
  try {
    await import('@durchschlag/einvoice');
  } catch {
    // A failed warm-up must never stop the server; the first request then loads the library itself.
  }
}
