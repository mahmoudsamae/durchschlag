import { hashToken, newToken, type Db, type MailDb, type Tx } from '@durchschlag/db';

// The worker's part of a sign-in, for tests: claim what is due, create the secret, store its hash, "send" it.
// Returns what the mail would carry, by address. The same calls as apps/worker/src/mail.ts, minus the transport.

export interface Delivered {
  readonly kind: 'login' | 'invite';
  readonly token: string;
  readonly nextPath: string | null;
}

export async function deliver(
  mail: MailDb,
  workerId = 'web-test',
): Promise<Map<string, Delivered>> {
  const sent = new Map<string, Delivered>();
  for (const row of await mail.claim(workerId, 50, 60)) {
    const token = newToken();
    const stored =
      row.kind === 'login'
        ? await mail.issueLoginToken(row, workerId, hashToken(token), 15 * 60)
        : await mail.issueInviteToken(row, workerId, hashToken(token));
    if (!stored) throw new Error('worker lost its row');
    await mail.complete(row, workerId);
    sent.set(row.email, { kind: row.kind, token, nextPath: row.nextPath });
  }
  return sent;
}

/** A database handle that records every statement run in an anonymous or user transaction. */
export interface Recorded {
  readonly db: Db;
  readonly statements: { readonly text: string; readonly valueKinds: readonly string[] }[];
}

export function recording(db: Db): Recorded {
  const statements: { text: string; valueKinds: string[] }[] = [];
  const spy = (fn: (tx: Tx) => Promise<unknown>) => (tx: Tx) =>
    fn({
      query: (text, values) => {
        statements.push({
          text,
          valueKinds: (values ?? []).map((v) =>
            v === null ? 'null' : Buffer.isBuffer(v) ? 'bytes' : typeof v,
          ),
        });
        return tx.query(text, values);
      },
    });
  return {
    statements,
    db: {
      withTenant: (context, fn) => db.withTenant(context, spy(fn) as typeof fn),
      withUser: (userId, fn) => db.withUser(userId, spy(fn) as typeof fn),
      withAnonymous: (fn) => db.withAnonymous(spy(fn) as typeof fn),
      close: () => db.close(),
    },
  };
}
