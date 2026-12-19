// Structured JSON logs, one object per line. Only the fields below exist, so a log line cannot carry file names,
// payloads or error messages (which can quote invoice content): the type of the fields is the policy.

export interface LogFields {
  readonly worker_id?: string;
  readonly job_id?: string;
  readonly trace_id?: string;
  readonly type?: string;
  readonly attempt?: number;
  readonly duration_ms?: number;
  /** A short code, never a message: a JobError code, an error class name, or a fixed word. */
  readonly code?: string;
  readonly status?: string;
  // The AI tiers (ADR-0015): ids, tier, tokens, cost, latency and an outcome code, never text.
  readonly tier?: string;
  /** Model name from configuration. */
  readonly model?: string;
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  /** Micro-euros. */
  readonly cost_micros?: number;
  readonly latency_ms?: number;
  /** Values replaced by redaction: a count. */
  readonly redactions?: number;
  /** accepted, rejected or failed. */
  readonly outcome?: string;
  /** The answer came from an earlier attempt: nothing was paid again. */
  readonly reused?: boolean;
  /** A storage key (tenant id and sha256), never a file name. */
  readonly storage_key?: string;
}

export type LogLevel = 'info' | 'warn' | 'error';

export type Logger = (level: LogLevel, msg: string, fields?: LogFields) => void;

/** Writes JSON lines to stdout. */
export const stdoutLogger: Logger = (level, msg, fields = {}) => {
  process.stdout.write(
    `${JSON.stringify({ ts: new Date().toISOString(), level, msg, ...fields })}\n`,
  );
};
