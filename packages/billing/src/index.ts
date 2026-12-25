// Public API of @durchschlag/billing (ADR-0019): the only place that talks to Stripe. Server code only, test mode only.

export const PACKAGE_NAME = '@durchschlag/billing';

export { appBaseUrl, assertBillingConfig, testKey, webhookSecret, workerKey } from './config.js';
export { BillingError, currentSubscription, isLive } from './gateway.js';
export type {
  BillingGateway,
  BillingLocale,
  CustomerSnapshot,
  RemoteSubscription,
  SubscriptionReader,
} from './gateway.js';
export { createStripeGateway } from './stripe.js';
export type { StripeOptions } from './stripe.js';
export { verifyWebhook, WEBHOOK_EVENTS } from './webhook.js';
export type { VerifiedEvent, WebhookVerdict } from './webhook.js';
