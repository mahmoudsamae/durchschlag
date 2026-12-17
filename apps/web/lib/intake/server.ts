import { DEMO_TENANT_ID, DEMO_USER_ID, type Tx, withTenant } from '@durchschlag/db';

import type { IntakeDeps } from './service';
import { fileUrl, fileUrlSecret, signFileToken } from './signing';
import { createLocalStorage, defaultStorageRoot, type StorageAdapter } from './storage';

// Wiring of the intake for the route handlers. Until accounts exist (session 7) every request works in the demo
// tenant that `db:seed:demo` creates; this file is the one place that changes when a session supplies the tenant.

export const requestTenant = (): { tenantId: string; userId: string } => ({
  tenantId: DEMO_TENANT_ID,
  userId: DEMO_USER_ID,
});

let storage: StorageAdapter | undefined;

export function intakeStorage(): StorageAdapter {
  storage ??= createLocalStorage(defaultStorageRoot(), (input, ttlSeconds) =>
    fileUrl(signFileToken(fileUrlSecret(), input, Math.floor(Date.now() / 1000), ttlSeconds)),
  );
  return storage;
}

export function intakeDeps(): IntakeDeps {
  const context = requestTenant();
  return {
    tenantId: context.tenantId,
    storage: intakeStorage(),
    withTenant: <T>(fn: (tx: Tx) => Promise<T>) => withTenant(context, fn),
  };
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
