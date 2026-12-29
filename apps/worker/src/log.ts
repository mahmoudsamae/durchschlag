import { logLine, type LogFields, type LogLevel } from '@durchschlag/core';

// Structured JSON logs, one object per line. Which fields exist and what they may hold is decided in one place for the
// worker and the web app (packages/core log-fields.ts, ADR-0022): never file names, payloads or error messages.

export type { LogFields, LogLevel };

export type Logger = (level: LogLevel, msg: string, fields?: LogFields) => void;

/** Writes JSON lines to stdout. */
export const stdoutLogger: Logger = (level, msg, fields = {}) => {
  process.stdout.write(`${logLine(new Date(), level, msg, fields)}\n`);
};
