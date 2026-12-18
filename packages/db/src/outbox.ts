import pg from 'pg';

// The worker's side of the mail outbox (ADR-0016). The web process only writes outbox rows (auth.request_login,
// auth.create_invite); the worker claims them, creates the secret, stores its hash and sends the mail. Secrets are
// born here, so the raw token exists only in this process and in the mail.

export interface OutboxMail {
  readonly id: string;
  readonly kind: 'login' | 'invite';
  readonly email: string;
  /** Login only: where to go after sign-in (a path of ours). */
  readonly nextPath: string | null;
  readonly attempt: number;
}

export interface MailDb {
  claim(workerId: string, limit: number, leaseSeconds: number): Promise<OutboxMail[]>;
  /** False when the caller no longer holds the row. */
  issueLoginToken(
    mail: OutboxMail,
    workerId: string,
    tokenHash: Buffer,
    ttlSeconds: number,
  ): Promise<boolean>;
  issueInviteToken(mail: OutboxMail, workerId: string, tokenHash: Buffer): Promise<boolean>;
  complete(mail: OutboxMail, workerId: string): Promise<boolean>;
  fail(mail: OutboxMail, workerId: string, error: string): Promise<boolean>;
  /** Housekeeping: deletes expired tokens, sessions, rate-limit windows and old mail rows. */
  purgeExpired(idleSeconds: number): Promise<number>;
  close(): Promise<void>;
}

/** A handle for the worker role. Exposes the outbox functions only. */
export function createMailDb(connectionString: string, options: { max?: number } = {}): MailDb {
  const pool = new pg.Pool({ connectionString, max: options.max ?? 4 });
  const ok = (r: pg.QueryResult<{ ok: boolean }>): boolean => r.rows[0]?.ok === true;
  return {
    async claim(workerId, limit, leaseSeconds) {
      const r = await pool.query<{
        id: string;
        kind: 'login' | 'invite';
        email: string;
        next_path: string | null;
        attempt: number;
      }>('SELECT id, kind, email, next_path, attempt FROM auth.claim_emails($1, $2, $3)', [
        workerId,
        limit,
        leaseSeconds,
      ]);
      return r.rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        email: row.email,
        nextPath: row.next_path,
        attempt: row.attempt,
      }));
    },
    async issueLoginToken(mail, workerId, tokenHash, ttlSeconds) {
      return ok(
        await pool.query<{ ok: boolean }>('SELECT auth.issue_login_token($1, $2, $3, $4) AS ok', [
          mail.id,
          workerId,
          tokenHash,
          ttlSeconds,
        ]),
      );
    },
    async issueInviteToken(mail, workerId, tokenHash) {
      return ok(
        await pool.query<{ ok: boolean }>('SELECT auth.issue_invite_token($1, $2, $3) AS ok', [
          mail.id,
          workerId,
          tokenHash,
        ]),
      );
    },
    async complete(mail, workerId) {
      return ok(
        await pool.query<{ ok: boolean }>('SELECT auth.complete_email($1, $2) AS ok', [
          mail.id,
          workerId,
        ]),
      );
    },
    async fail(mail, workerId, error) {
      return ok(
        await pool.query<{ ok: boolean }>('SELECT auth.fail_email($1, $2, $3) AS ok', [
          mail.id,
          workerId,
          error,
        ]),
      );
    },
    async purgeExpired(idleSeconds) {
      const r = await pool.query<{ n: number }>('SELECT auth.purge_expired($1) AS n', [
        idleSeconds,
      ]);
      return r.rows[0]?.n ?? 0;
    },
    close: () => pool.end(),
  };
}
