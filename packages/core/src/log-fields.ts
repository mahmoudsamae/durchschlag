// The allow list of the logs (ADR-0022), one for the web app and the worker. A log line is JSON with a fixed message and
// the fields below, nothing else: an unknown field is dropped, and a value that does not look like its field becomes
// "invalid". So a file name, a customer, an IBAN or a token passed by mistake never reaches the log, whatever the types
// say at the place that logs. Pure: writing the line is up to the app.

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogFields {
  readonly worker_id?: string | undefined;
  readonly job_id?: string | undefined;
  /** The id of the web request, handed on to every job it creates. 32 hex characters. */
  readonly trace_id?: string | undefined;
  /** Job type. */
  readonly type?: string | undefined;
  readonly attempt?: number | undefined;
  readonly duration_ms?: number | undefined;
  /** A short code, never a message: a JobError code, an error class name, or a fixed word. */
  readonly code?: string | undefined;
  /** A state, an HTTP status or a small count. */
  readonly status?: string | number | undefined;
  readonly method?: string | undefined;
  /** The route as written in the code ("/invoices/[id]"), never the address that was asked for. */
  readonly route?: string | undefined;
  // The AI tiers (ADR-0015): ids, tier, tokens, cost, latency and an outcome code, never text.
  readonly tier?: string | undefined;
  /** Model name from configuration. */
  readonly model?: string | undefined;
  readonly input_tokens?: number | undefined;
  readonly output_tokens?: number | undefined;
  /** Micro-euros. */
  readonly cost_micros?: number | undefined;
  readonly latency_ms?: number | undefined;
  /** Values replaced by redaction: a count. */
  readonly redactions?: number | undefined;
  /** accepted, rejected or failed. */
  readonly outcome?: string | undefined;
  /** The answer came from an earlier attempt: nothing was paid again. */
  readonly reused?: boolean | undefined;
  /** A storage key (tenant id and sha256), never a file name. */
  readonly storage_key?: string | undefined;
}

type Check = (value: unknown) => boolean;

const text =
  (pattern: RegExp): Check =>
  (value) =>
    typeof value === 'string' && pattern.test(value);
const count: Check = (value) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/**
 * A code is words ("pdf_unreadable", "TypeError", "BR-DE-15"): parts of letters with at most one digit after them, or a
 * number of at most three digits. A token, an account, an invoice number or a file name does not have that shape.
 */
const CODE = /^[A-Za-z]+\d?(?:[_-](?:[A-Za-z]+\d?|\d{1,3}|[45]xx))*$/;
const code: Check = (value) => typeof value === 'string' && value.length <= 60 && CODE.test(value);

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

const CHECKS: Readonly<Record<keyof LogFields, Check>> = {
  // From our own configuration (host name, process id, random characters), never from a request or a document.
  worker_id: text(/^[\w.-]{1,100}$/),
  job_id: text(new RegExp(`^${UUID}$`)),
  trace_id: text(/^[0-9a-f]{32}$/),
  type: text(/^[a-z_]{1,40}$/),
  attempt: count,
  duration_ms: count,
  code,
  status: (value) =>
    (count(value) && Number(value) < 10_000) || text(/^(?:\d{1,4}|[a-z][a-z_-]{0,29})$/)(value),
  method: text(/^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/),
  route: text(/^(?:other|\/|(?:\/(?:[a-z][a-z-]*|\[[A-Za-z]+\]))+)$/),
  tier: text(/^[a-z_-]{1,20}$/),
  model: text(/^claude-[a-z0-9-]{1,40}$/),
  input_tokens: count,
  output_tokens: count,
  cost_micros: count,
  latency_ms: count,
  redactions: count,
  outcome: text(/^[a-z_]{1,20}$/),
  reused: (value) => typeof value === 'boolean',
  storage_key: text(new RegExp(`^${UUID}/(?:[a-z]+/)*[0-9a-f]{64}(?:\\.[a-z.]{1,12})?$`)),
};

export const LOG_FIELD_NAMES = Object.keys(CHECKS) as readonly (keyof LogFields)[];

/** Lower case words, fixed at the place that logs. */
const MESSAGE = /^[a-z][a-z -]{0,59}$/;

/** Only allowed fields, each with a value of the right shape. Undefined values are left out. */
export function safeLogFields(
  fields: Readonly<Record<string, unknown>>,
): Record<string, string | number | boolean> {
  const safe: Record<string, string | number | boolean> = {};
  for (const name of LOG_FIELD_NAMES) {
    const value = Object.hasOwn(fields, name) ? fields[name] : undefined;
    if (value === undefined) continue;
    safe[name] = CHECKS[name](value) ? (value as string | number | boolean) : 'invalid';
  }
  return safe;
}

/** One log line without the line break. */
export function logLine(
  at: Date,
  level: LogLevel,
  message: string,
  fields: LogFields = {},
): string {
  return JSON.stringify({
    ts: at.toISOString(),
    level,
    msg: MESSAGE.test(message) ? message : 'invalid',
    ...safeLogFields(fields as Readonly<Record<string, unknown>>),
  });
}

/** What may be logged about a failure: its class name, never its message (which can quote an invoice). */
export function errorName(error: unknown): string {
  return error instanceof Error && code(error.name) ? error.name : 'Error';
}
