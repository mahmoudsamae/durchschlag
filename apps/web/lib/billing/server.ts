import {
  createStripeGateway,
  testKey,
  webhookSecret as readWebhookSecret,
  type BillingGateway,
} from '@durchschlag/billing';

// Wiring of Stripe for the server actions and the webhook. Test mode only: another key than a test key throws.

let gateway: BillingGateway | undefined;

/** Undefined without a key: plans and limits still work, buying does not. */
export function billingGateway(): BillingGateway | undefined {
  const key = testKey(process.env, 'STRIPE_SECRET_KEY');
  if (key !== undefined) gateway ??= createStripeGateway(key);
  return key === undefined ? undefined : gateway;
}

export const webhookSecret = (): string | undefined => readWebhookSecret(process.env);
