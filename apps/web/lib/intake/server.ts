import { fileUrl, fileUrlSecret, signFileToken } from './signing';
import { createLocalStorage, defaultStorageRoot, type StorageAdapter } from './storage';

// What the route handlers share. The tenant always comes from the session (lib/invoices/deps.ts).

let storage: StorageAdapter | undefined;

export function intakeStorage(): StorageAdapter {
  storage ??= createLocalStorage(defaultStorageRoot(), (input, ttlSeconds) =>
    fileUrl(signFileToken(fileUrlSecret(), input, Math.floor(Date.now() / 1000), ttlSeconds)),
  );
  return storage;
}

/** JSON without caching; error bodies carry a code only. */
export const json = (body: unknown, status: number): Response =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export const notFound = (): Response => new Response('Not Found', { status: 404 });

/**
 * Refuses cross-site requests. Browsers send Sec-Fetch-Site; a request from another site's page is refused even
 * before the custom X-File-Name header would make it a preflighted CORS request.
 */
export function crossSite(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site');
  return site !== null && site !== 'same-origin' && site !== 'none';
}
