import { DEMO_LIMITS } from '@durchschlag/core';

import type { Tx } from './db.js';

// Demo sandboxes (ADR-0006, migration 0021): starting one, its limits and the seed slots. A sandbox is an ordinary
// tenant; everything else works through the ordinary functions. Deleting one is the worker's (queue.ts).

export type StartDemoResult = 'started' | 'token_used' | 'ip_limited' | 'busy';

/**
 * Creates tenant, demo user and demo session in one transaction. Call it only after Turnstile confirmed the token.
 * `ipBucket` is a keyed hash that starts with `d:`. `previousHash` is the session the browser had: if it is a demo
 * session, that sandbox ends when the new one exists.
 */
export async function startDemo(
  tx: Tx,
  input: {
    tokenHash: Buffer;
    ipBucket: string;
    sessionHash: Buffer;
    previousHash: Buffer | null;
    companyName: string;
    maxLive?: number;
  },
): Promise<StartDemoResult> {
  const r = await tx.query<{ result: StartDemoResult }>(
    'SELECT auth.start_demo($1, $2, $3, $4, $5, $6, $7, $8, $9) AS result',
    [
      input.tokenHash,
      input.ipBucket,
      input.sessionHash,
      input.previousHash,
      input.companyName,
      DEMO_LIMITS.startsPerClient,
      DEMO_LIMITS.startWindowSeconds,
      DEMO_LIMITS.ttlSeconds,
      input.maxLive ?? DEMO_LIMITS.maxLive,
    ],
  );
  const result = r.rows[0]?.result;
  if (!result) throw new Error('startDemo returned nothing');
  return result;
}

/** Ends a demo session together with its sandbox. False, and nothing happens, for any other session. */
export async function endDemo(tx: Tx, sessionHash: Buffer): Promise<boolean> {
  const r = await tx.query<{ ok: boolean }>('SELECT auth.end_demo($1) AS ok', [sessionHash]);
  return r.rows[0]?.ok === true;
}

export interface DemoSandbox {
  readonly expiresAt: Date;
  readonly seedState: 'waiting' | 'seeding' | 'ready';
  /** The seed ended without everything because a service was down. */
  readonly seedIncomplete: boolean;
  /** Invoices the visitor finalized, without the prepared ones. */
  readonly ownInvoices: number;
  readonly uploadsUsed: number;
  readonly exportsUsed: number;
}

/** The sandbox behind the current tenant (inside `withTenant` or `withJob`), or null for a real company. */
export async function demoSandbox(tx: Tx): Promise<DemoSandbox | null> {
  const r = await tx.query<{
    expires_at: Date;
    seed_state: DemoSandbox['seedState'];
    seed_incomplete: boolean;
    own_invoices: number;
    uploads_used: number;
    exports_used: number;
  }>('SELECT * FROM app.demo_sandbox()');
  const row = r.rows[0];
  if (!row) return null;
  return {
    expiresAt: row.expires_at,
    seedState: row.seed_state,
    seedIncomplete: row.seed_incomplete,
    ownInvoices: row.own_invoices,
    uploadsUsed: row.uploads_used,
    exportsUsed: row.exports_used,
  };
}

/** Takes one upload or export of the sandbox. False: none left. Always true for a real company. */
export async function takeDemoSlot(tx: Tx, kind: 'upload' | 'export'): Promise<boolean> {
  const max = kind === 'upload' ? DEMO_LIMITS.uploads : DEMO_LIMITS.exports;
  const r = await tx.query<{ ok: boolean }>('SELECT app.take_demo_slot($1, $2) AS ok', [kind, max]);
  return r.rows[0]?.ok === true;
}

/** Gives an upload back when the file was refused before it was stored. */
export async function releaseDemoUpload(tx: Tx): Promise<void> {
  await tx.query('SELECT app.release_demo_upload()');
}

/** `none`: the tenant is no sandbox. */
export type SeedSlot = 'seeding' | 'waiting' | 'ready' | 'none';

/** Asks for a seed slot or renews the one held. Call it at least every `leaseSeconds` while working. */
export async function takeSeedSlot(tx: Tx, leaseSeconds: number): Promise<SeedSlot> {
  const r = await tx.query<{ state: SeedSlot }>('SELECT app.take_seed_slot($1, $2) AS state', [
    DEMO_LIMITS.maxSeeding,
    leaseSeconds,
  ]);
  return r.rows[0]?.state ?? 'none';
}

/** The seed is over. `invoices`: how many invoices (380) it finalized. */
export async function finishDemoSeed(
  tx: Tx,
  input: { invoices: number; incomplete: boolean },
): Promise<void> {
  await tx.query('SELECT app.finish_seed($1, $2)', [input.invoices, input.incomplete]);
}
