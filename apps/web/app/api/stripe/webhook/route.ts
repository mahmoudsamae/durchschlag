import { verifyWebhook } from '@durchschlag/billing';
import { receiveStripeEvent, sharedDb } from '@durchschlag/db';

import { webhookSecret } from '../../../../lib/billing/server';
import { json, notFound } from '../../../../lib/intake/server';
import { noteFailure, requestId, withRequest } from '../../../../lib/observability/request';

// POST /api/stripe/webhook (ADR-0019): the inbox of Stripe. In this order: size cap, raw body, signature, test mode.
// Only then the event is stored together with a job, in one transaction. This route never talks to Stripe and cannot
// change a subscription: the worker asks Stripe what is true and applies it.
//
// 200 stored, seen before, or none of our business | 400 not proven to be from Stripe's test mode | 413 | 404 not set up
// | 500 the database is away (Stripe sends it again).

export const dynamic = 'force-dynamic';

/** Real events are a few kilobytes. */
const MAX_BYTES = 256 * 1024;

async function readCapped(request: Request): Promise<Buffer | null> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BYTES) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = (await reader.read()) as ReadableStreamReadResult<Uint8Array>;
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export const POST = withRequest(
  '/api/stripe/webhook',
  async (request: Request): Promise<Response> => {
    const secret = webhookSecret();
    if (secret === undefined) return notFound();
    const raw = await readCapped(request);
    if (raw === null) return json({ error: 'too_large' }, 413);
    const verdict = verifyWebhook(raw, request.headers.get('stripe-signature'), secret);
    if (verdict.kind === 'refused') return json({ error: verdict.reason }, 400);
    if (verdict.kind === 'irrelevant') return json({ received: true }, 200);
    try {
      await sharedDb().withAnonymous(
        (tx) => receiveStripeEvent(tx, verdict.event),
        await requestId(),
      );
    } catch (error) {
      noteFailure(error);
      return json({ error: 'internal' }, 500);
    }
    return json({ received: true }, 200);
  },
);
