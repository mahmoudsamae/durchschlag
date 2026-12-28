import { SESSION_IDLE_SECONDS } from '@durchschlag/core';
import { hashToken, newToken, resolveSession, startDemo } from '@durchschlag/db';

import type { AuthDeps } from '../auth/service';
import { demoBucket } from '../auth/buckets';
import { DEMO_COMPANY } from './company';
import { type TurnstileConfig, verifyTurnstile, type VerifyOptions } from './turnstile';

// Starting a sandbox (ADR-0006), free of Next.js. The order matters: nobody with a real session, then Cloudflare,
// then one database call that counts, reserves and creates in one transaction (auth.start_demo).

export interface DemoDeps extends AuthDeps {
  readonly turnstile: TurnstileConfig;
  readonly verify?: VerifyOptions;
  /** Tests lower the cap; everything else uses DEMO_LIMITS. */
  readonly maxLive?: number;
}

export type StartRefusal =
  /** Signed in with a real account: sign out first, nothing is ended behind the person's back. */
  | 'signed-in'
  /** Turnstile did not confirm the visitor. */
  | 'check-failed'
  /** Turnstile could not be reached. */
  | 'check-unavailable'
  | 'too-many'
  | 'busy';

export type StartOutcome =
  | { readonly ok: true; readonly secret: string }
  | { readonly ok: false; readonly reason: StartRefusal };

export async function startSandbox(
  deps: DemoDeps,
  input: {
    readonly token: unknown;
    readonly ip: string | null;
    readonly previousSecret: string | null;
  },
): Promise<StartOutcome> {
  const previousHash = input.previousSecret === null ? null : hashToken(input.previousSecret);
  if (previousHash) {
    const current = await deps.db.withAnonymous((tx) =>
      resolveSession(tx, previousHash, SESSION_IDLE_SECONDS),
    );
    if (current?.kind === 'user') return { ok: false, reason: 'signed-in' };
  }
  const verified = await verifyTurnstile(deps.turnstile, input, deps.verify);
  if (!verified.ok) {
    return {
      ok: false,
      reason: verified.reason === 'rejected' ? 'check-failed' : 'check-unavailable',
    };
  }
  const secret = newToken();
  const result = await deps.db.withAnonymous((tx) =>
    startDemo(tx, {
      tokenHash: verified.tokenHash,
      ipBucket: demoBucket(deps.secret, input.ip),
      sessionHash: hashToken(secret),
      previousHash,
      companyName: DEMO_COMPANY,
      ...(deps.maxLive === undefined ? {} : { maxLive: deps.maxLive }),
    }),
  );
  switch (result) {
    case 'started':
      return { ok: true, secret };
    case 'ip_limited':
      return { ok: false, reason: 'too-many' };
    case 'busy':
      return { ok: false, reason: 'busy' };
    case 'token_used':
      return { ok: false, reason: 'check-failed' };
  }
}
