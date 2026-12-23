import { describe, expect, it } from 'vitest';

import { signedEvent, TEST_WEBHOOK_SECRET } from './testing.js';
import { verifyWebhook, WEBHOOK_EVENTS } from './webhook.js';

const SUB = { type: 'customer.subscription.updated', customer: 'cus_A' } as const;
const refused = { kind: 'refused', reason: 'signature' };

describe('verifyWebhook', () => {
  it('accepts a signed event and keeps only id, type, customer and time', () => {
    const e = signedEvent({ ...SUB, object: { status: 'active', secret: 'nope' } });
    const verdict = verifyWebhook(e.body, e.signature, TEST_WEBHOOK_SECRET);
    expect(verdict).toMatchObject({
      kind: 'event',
      event: { id: e.id, type: SUB.type, customerId: 'cus_A' },
    });
    if (verdict.kind === 'event')
      expect(Object.keys(verdict.event).sort()).toEqual(['created', 'customerId', 'id', 'type']);
  });

  it('refuses a tampered body', () => {
    const e = signedEvent(SUB);
    const body = e.body.replace('cus_A', 'cus_B');
    expect(body).not.toBe(e.body);
    expect(verifyWebhook(body, e.signature, TEST_WEBHOOK_SECRET)).toEqual(refused);
  });

  it('refuses a wrong secret, a missing header and a malformed header', () => {
    const e = signedEvent(SUB, { secret: 'whsec_somebody_else' });
    expect(verifyWebhook(e.body, e.signature, TEST_WEBHOOK_SECRET)).toEqual(refused);
    const good = signedEvent(SUB);
    expect(verifyWebhook(good.body, null, TEST_WEBHOOK_SECRET)).toEqual(refused);
    expect(verifyWebhook(good.body, 't=1,v1=zz', TEST_WEBHOOK_SECRET)).toEqual(refused);
  });

  it('refuses an old timestamp (300 seconds of tolerance)', () => {
    const now = Math.floor(Date.now() / 1000);
    const old = signedEvent(SUB, { timestamp: now - 310 });
    expect(verifyWebhook(old.body, old.signature, TEST_WEBHOOK_SECRET)).toEqual(refused);
    const recent = signedEvent(SUB, { timestamp: now - 200 });
    expect(verifyWebhook(recent.body, recent.signature, TEST_WEBHOOK_SECRET).kind).toBe('event');
  });

  it('refuses live events even with a good signature', () => {
    const e = signedEvent({ ...SUB, livemode: true });
    expect(verifyWebhook(e.body, e.signature, TEST_WEBHOOK_SECRET)).toEqual({
      kind: 'refused',
      reason: 'livemode',
    });
  });

  it('knows the five events and ignores the rest, and events without a customer', () => {
    for (const type of WEBHOOK_EVENTS) {
      const e = signedEvent({ type, customer: 'cus_A' });
      expect(verifyWebhook(e.body, e.signature, TEST_WEBHOOK_SECRET).kind, type).toBe('event');
    }
    for (const input of [
      { type: 'charge.refunded', customer: 'cus_A' },
      { type: SUB.type, customer: null },
    ]) {
      const e = signedEvent(input);
      expect(verifyWebhook(e.body, e.signature, TEST_WEBHOOK_SECRET).kind).toBe('irrelevant');
    }
  });
});
