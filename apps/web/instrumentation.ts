// Runs once when the Next.js server starts (Node.js runtime only). It only loads the e-invoice code, so the
// first X-ray or "Prüfen" after a deploy does not pay for loading it: no request handling, no I/O of our own.
// @e-invoice-eu/core (inside @durchschlag/einvoice) is in serverExternalPackages, so it is loaded through
// Node's module cache, which the route handlers share. docs/evidence.md has the measurement.
export async function register(): Promise<void> {
  if (process.env['NEXT_RUNTIME'] !== 'nodejs') return;
  try {
    await import('@durchschlag/einvoice');
  } catch {
    // A failed warm-up must never stop the server; the first request then loads the library itself.
  }
}
