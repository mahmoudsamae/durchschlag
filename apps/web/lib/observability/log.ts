import { errorName, logLine, type LogFields, type LogLevel } from '@durchschlag/core';

// The web app's log: the same JSON lines and the same allow list as the worker (packages/core log-fields.ts, ADR-0022).
// The only place of the web app that writes to the output; a test forbids console output everywhere else.

export function log(level: LogLevel, message: string, fields: LogFields = {}): void {
  process.stdout.write(`${logLine(new Date(), level, message, fields)}\n`);
}

/** A failure that was handled: the class of the error (or a short code), never its message. */
export function logFailure(message: string, error: unknown, fields: LogFields = {}): void {
  log('error', message, { code: errorName(error), ...fields });
}
