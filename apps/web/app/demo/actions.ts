'use server';

import { DEMO_LIMITS } from '@durchschlag/core';
import { redirect } from 'next/navigation';

import { authDeps, authorize, clientIp } from '../../lib/auth/context';
import { readSessionSecret, writeSessionCookie } from '../../lib/auth/session';
import { startSandbox, type StartRefusal } from '../../lib/demo/service';
import { advanceDemoSeed, type SeedProgress } from '../../lib/demo/seed';
import { turnstileConfig } from '../../lib/demo/turnstile';
import { memberDeps } from '../../lib/invoices/deps';

export type StartState = { readonly error: Exclude<StartRefusal, 'busy'> | 'failed' };

/**
 * "Demo starten" and "Neu starten" (ADR-0006). The only thing taken from the browser is the Turnstile token, and it
 * counts only once Cloudflare has confirmed it. On success the browser holds a demo session under the usual cookie.
 */
export async function startDemoAction(token: unknown): Promise<StartState> {
  let outcome: Awaited<ReturnType<typeof startSandbox>>;
  try {
    outcome = await startSandbox(
      { ...authDeps(), turnstile: turnstileConfig() },
      { token, ip: await clientIp(), previousSecret: await readSessionSecret() },
    );
  } catch (error) {
    console.error(`demo start: ${error instanceof Error ? error.name : 'Error'}`);
    return { error: 'failed' };
  }
  if (outcome.ok) {
    await writeSessionCookie(outcome.secret, DEMO_LIMITS.ttlSeconds);
    redirect('/demo/prepare');
  }
  if (outcome.reason === 'busy') redirect('/demo/busy');
  return { error: outcome.reason };
}

/**
 * One step of filling the caller's own sandbox (lib/demo/seed.ts), asked for again and again by the page that waits.
 * Takes nothing from the browser. Null: no demo session (any more), or this step failed and may be repeated.
 */
export async function advanceSeedAction(): Promise<SeedProgress | null> {
  const access = await authorize('invoice.write');
  if (!access.ok || access.member.kind !== 'demo') return null;
  try {
    return await advanceDemoSeed(access.member, memberDeps(access.member));
  } catch (error) {
    console.error(`demo seed: ${error instanceof Error ? error.name : 'Error'}`);
    return null;
  }
}
