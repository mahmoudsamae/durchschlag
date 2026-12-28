// The limits of a demo sandbox (ADR-0006), in one place. A sandbox runs the same code as every company; these numbers
// are the only difference, and the database applies them atomically (migration 0021).
export const DEMO_LIMITS = {
  /** A sandbox and its session end this long after the start. Never extended. */
  ttlSeconds: 24 * 60 * 60,
  /** New sandboxes per client address and window. The address is stored only as a keyed hash. */
  startsPerClient: 3,
  startWindowSeconds: 60 * 60,
  /** Sandboxes that exist at the same time. An expired one counts until it is deleted. */
  maxLive: 200,
  /** Sandboxes that are filled with example data at the same time; the others wait. */
  maxSeeding: 5,
  /** Own files of the visitor, and the size of each. */
  uploads: 10,
  uploadMaxBytes: 2 * 1024 * 1024,
  /** Invoices (380) the visitor finalizes; the prepared ones do not count. */
  finalizedInvoices: 20,
  exports: 10,
  /** Deletion starts this long after the end, so requests that were running have finished. */
  purgeGraceSeconds: 5 * 60,
} as const;

/** Text on every final PDF of a sandbox and in the note of its XML. */
export const DEMO_WATERMARK = 'DEMO – keine gültige Rechnung';
