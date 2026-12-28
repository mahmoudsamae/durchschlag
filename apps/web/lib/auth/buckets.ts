import { createHmac } from 'node:crypto';

import { ipBucketId } from './client-ip';

// Rate-limit bucket names: keyed hashes, so the table never holds an address or an IP in the clear (data protection)
// and a leaked table cannot be used to guess addresses without the secret.

const hmac = (secret: string, label: string, value: string): string =>
  `${label}:${createHmac('sha256', secret).update(`${label}\0${value}`).digest('hex')}`;

export const emailBucket = (secret: string, email: string): string =>
  hmac(secret, 'e', email.trim().toLowerCase());

/** Starts of a demo sandbox. The prefix `d:` also makes the row go as soon as its hour is over (migration 0021). */
export const demoBucket = (secret: string, ip: string | null): string =>
  hmac(secret, 'd', ipBucketId(ip));

export const ipBucket = (secret: string, ip: string | null): string =>
  hmac(secret, 'i', ipBucketId(ip));
