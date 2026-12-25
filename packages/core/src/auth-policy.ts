// The numbers of the sign-in design (ADR-0016), in one place so the web app, the worker and the tests agree.
// Each value and its reason is written down in the ADR.

/** Idle timeout of a session: no request for this long ends it (OWASP Session Management: idle timeout). */
export const SESSION_IDLE_SECONDS = 2 * 60 * 60;
/** Absolute lifetime of a session, however active (OWASP: absolute timeout). Never extended. */
export const SESSION_ABSOLUTE_SECONDS = 12 * 60 * 60;
/** A login link works for this long and once (OWASP Forgot Password: short-lived, single-use token). */
export const LOGIN_LINK_SECONDS = 15 * 60;
/** An invitation works for this many days and once. */
export const INVITE_DAYS = 7;
/** Risky actions need a sign-in this recent; otherwise the user confirms again by a fresh link. */
export const STEP_UP_SECONDS = 15 * 60;

/** Requests for a login link per window: per address and per client IP. Fixed windows, kept in PostgreSQL. */
export const LOGIN_RATE_LIMITS = { emailMax: 5, ipMax: 20, windowSeconds: 15 * 60 } as const;

/** Where a step-up sign-in may send the user afterwards: paths of ours, no query, no host. */
export const STEP_UP_RETURN_PATHS = [
  '/settings/company',
  '/settings/team',
  '/settings/billing',
] as const;
