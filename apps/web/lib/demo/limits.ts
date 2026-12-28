import { DEMO_LIMITS } from '@durchschlag/core';

// What the browser needs to know about the limits of a sandbox (ADR-0006). The server applies them (upload-limit.ts).

export const DEMO_UPLOAD_CODES = ['demo_limit', 'demo_too_large'] as const;
export type DemoUploadCode = (typeof DEMO_UPLOAD_CODES)[number];
export const isDemoUploadCode = (value: unknown): value is DemoUploadCode =>
  typeof value === 'string' && (DEMO_UPLOAD_CODES as readonly string[]).includes(value);

/** The numbers for the sentences about the limits. */
export const DEMO_NUMBERS = {
  files: DEMO_LIMITS.uploads,
  mb: DEMO_LIMITS.uploadMaxBytes / 1024 / 1024,
  invoices: DEMO_LIMITS.finalizedInvoices,
  exports: DEMO_LIMITS.exports,
};

/** Whole minutes until the sandbox ends, rounded up, never below zero. */
export const minutesLeft = (expiresAt: Date, now: Date): number =>
  Math.max(0, Math.ceil((expiresAt.getTime() - now.getTime()) / 60_000));
