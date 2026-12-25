import Stripe from 'stripe';

// The webhook of Stripe, first half: is this message really from Stripe, and does it matter? Nothing in the payload
// is believed beyond "something happened to this customer": the worker asks Stripe for the state (ADR-0019).

export const WEBHOOK_EVENTS = [
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.payment_failed',
] as const;

/** Signatures older than this are refused (replay of a captured request). */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

export interface VerifiedEvent {
  readonly id: string;
  readonly type: string;
  readonly customerId: string;
  readonly created: Date;
}

export type WebhookVerdict =
  | { readonly kind: 'event'; readonly event: VerifiedEvent }
  /** Genuine, but nothing for us to do. */
  | { readonly kind: 'irrelevant' }
  /** Not proven to come from Stripe's test mode: 400 and no further work. */
  | { readonly kind: 'refused'; readonly reason: 'signature' | 'livemode' };

const idOf = (value: unknown): string | null => {
  if (typeof value === 'string') return value;
  const id = (value as { id?: unknown } | null | undefined)?.id;
  return typeof id === 'string' ? id : null;
};

/** `raw` is the body exactly as received: the signature covers its bytes. */
export function verifyWebhook(
  raw: Buffer | string,
  signature: string | null,
  secret: string,
): WebhookVerdict {
  let event: Stripe.Event;
  try {
    if (signature === null) return { kind: 'refused', reason: 'signature' };
    event = Stripe.webhooks.constructEvent(raw, signature, secret, SIGNATURE_TOLERANCE_SECONDS);
  } catch {
    return { kind: 'refused', reason: 'signature' };
  }
  // Test mode only: anything that does not say `livemode: false` is refused.
  if ((event as { livemode?: unknown }).livemode !== false)
    return { kind: 'refused', reason: 'livemode' };
  if (!(WEBHOOK_EVENTS as readonly string[]).includes(event.type)) return { kind: 'irrelevant' };
  const customerId = idOf((event.data.object as { customer?: unknown }).customer);
  if (customerId === null) return { kind: 'irrelevant' };
  return {
    kind: 'event',
    event: {
      id: event.id,
      type: event.type,
      customerId,
      created: new Date(event.created * 1000),
    },
  };
}
