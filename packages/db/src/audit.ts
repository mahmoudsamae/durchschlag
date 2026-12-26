import { createHash } from 'node:crypto';

import { UUID, type Tx } from './db.js';

// The audit log (ADR-0017, migration 0013). The database appends events from triggers; this file reads them and
// verifies the chain. The canonical text below is the same one the SQL function app.audit_append hashes, version 1:
// a test compares both implementations on real rows, so they cannot drift apart.

export const AUDIT_GENESIS_HASH = '0'.repeat(64);

export type AuditActorKind = 'user' | 'worker' | 'system';

export interface AuditEvent {
  readonly tenantId: string;
  readonly seq: number;
  /** Milliseconds since the epoch, UTC. */
  readonly atMs: number;
  readonly actorKind: AuditActorKind;
  readonly actorId: string | null;
  /** e.g. `invoice.finalized`; the UI has a German label for each. */
  readonly action: string;
  readonly targetType:
    'invoice' | 'artifact' | 'user' | 'tenant' | 'range' | 'export' | 'customer' | 'incoming';
  readonly targetId: string | null;
  /** Ids, codes and masked values; flat, strings only (the database refuses anything else). */
  readonly payload: Readonly<Record<string, string>>;
  readonly prevHash: string;
  readonly hash: string;
}

/** `{"k":"v",...}` with the keys in bytewise order and no whitespace. */
export function canonicalPayload(payload: Readonly<Record<string, string>>): string {
  const keys = Object.keys(payload).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${keys.map((k) => `"${k}":"${payload[k] ?? ''}"`).join(',')}}`;
}

/** The text that is hashed, without the hash itself. One value per line; the previous hash is the last line. */
export function canonicalEvent(event: Omit<AuditEvent, 'hash'>): string {
  return [
    'durchschlag-audit-v1',
    event.tenantId,
    String(event.seq),
    String(event.atMs),
    event.actorKind,
    event.actorId ?? '',
    event.action,
    event.targetType,
    event.targetId ?? '',
    canonicalPayload(event.payload),
    event.prevHash,
  ].join('\n');
}

export const hashEvent = (event: Omit<AuditEvent, 'hash'>): string =>
  createHash('sha256').update(canonicalEvent(event), 'utf8').digest('hex');

export interface AuditHead {
  readonly seq: number;
  readonly hash: string;
}

export type ChainVerdict =
  | { readonly ok: true; readonly count: number; readonly head: AuditHead }
  | {
      readonly ok: false;
      /** The first row that does not fit (or the first missing one). */
      readonly seq: number;
      readonly reason:
        | 'start' // the chain does not begin at seq 1 with the genesis hash
        | 'gap' // a row is missing, or the rows are not in order
        | 'link' // a row's prev_hash is not the hash of the row before it
        | 'hash' // a row's content does not match its hash (changed, or its seq/time swapped)
        | 'head'; // the chain ends elsewhere than the head that was expected (rows cut off at the end)
    };

/**
 * Verifies a whole chain, rows in ascending seq order. `expectedHead` is the head the caller trusts: the one the
 * database keeps, or one from an earlier export or screenshot. Without it the verdict cannot tell that the LAST
 * rows were cut off; with it, it can (that is the point of showing the head hash in the UI and in every export).
 */
export function verifyAuditChain(
  rows: readonly AuditEvent[],
  expectedHead?: AuditHead,
): ChainVerdict {
  let prevHash = AUDIT_GENESIS_HASH;
  let expectedSeq = 1;
  for (const row of rows) {
    if (row.seq !== expectedSeq) {
      return { ok: false, seq: expectedSeq, reason: expectedSeq === 1 ? 'start' : 'gap' };
    }
    if (row.prevHash !== prevHash) return { ok: false, seq: row.seq, reason: 'link' };
    const { hash, ...rest } = row;
    if (hashEvent(rest) !== hash) return { ok: false, seq: row.seq, reason: 'hash' };
    prevHash = hash;
    expectedSeq += 1;
  }
  const head: AuditHead = { seq: expectedSeq - 1, hash: prevHash };
  if (expectedHead && (expectedHead.seq !== head.seq || expectedHead.hash !== head.hash)) {
    return { ok: false, seq: Math.min(expectedHead.seq, head.seq) + 1, reason: 'head' };
  }
  return { ok: true, count: rows.length, head };
}

interface AuditRow {
  tenant_id: string;
  seq: string;
  at_ms: string;
  actor_kind: AuditActorKind;
  actor_id: string | null;
  action: string;
  target_type: AuditEvent['targetType'];
  target_id: string | null;
  payload: Record<string, string>;
  prev_hash: string;
  hash: string;
}

const COLUMNS =
  'tenant_id, seq, at_ms, actor_kind, actor_id, action, target_type, target_id, payload, prev_hash, hash';

const toEvent = (r: AuditRow): AuditEvent => ({
  tenantId: r.tenant_id,
  seq: Number(r.seq),
  atMs: Number(r.at_ms),
  actorKind: r.actor_kind,
  actorId: r.actor_id,
  action: r.action,
  targetType: r.target_type,
  targetId: r.target_id,
  payload: r.payload,
  prevHash: r.prev_hash,
  hash: r.hash,
});

/** The whole chain of the transaction's tenant, oldest first (pages of 1000, so it never holds one huge result). */
export async function readAuditChain(tx: Tx): Promise<AuditEvent[]> {
  const all: AuditEvent[] = [];
  for (let after = 0; ;) {
    const r = await tx.query<AuditRow>(
      `SELECT ${COLUMNS} FROM audit_log WHERE seq > $1 ORDER BY seq LIMIT 1000`,
      [after],
    );
    all.push(...r.rows.map(toEvent));
    if (r.rows.length < 1000) return all;
    after = all[all.length - 1]?.seq ?? after;
  }
}

/** The newest events about one invoice (its timeline), newest first. */
export async function listInvoiceAudit(
  tx: Tx,
  invoiceId: string,
  limit = 50,
): Promise<AuditEvent[]> {
  if (!UUID.test(invoiceId)) throw new TypeError('invoice id must be a UUID');
  const r = await tx.query<AuditRow>(
    `SELECT ${COLUMNS} FROM audit_log
      WHERE (target_type = 'invoice' AND target_id = $1::uuid)
         OR (target_type = 'artifact' AND payload ->> 'invoice' = $1::uuid::text)
      ORDER BY seq DESC LIMIT $2`,
    [invoiceId, limit],
  );
  return r.rows.map(toEvent);
}

/** The newest events about one incoming invoice (its timeline), newest first. */
export async function listIncomingAudit(
  tx: Tx,
  incomingId: string,
  limit = 50,
): Promise<AuditEvent[]> {
  if (!UUID.test(incomingId)) throw new TypeError('incoming id must be a UUID');
  const r = await tx.query<AuditRow>(
    `SELECT ${COLUMNS} FROM audit_log
      WHERE target_type = 'incoming' AND target_id = $1::uuid
      ORDER BY seq DESC LIMIT $2`,
    [incomingId, limit],
  );
  return r.rows.map(toEvent);
}

/** The newest events of the current tenant, newest first. */
export async function listRecentAudit(tx: Tx, limit = 20): Promise<AuditEvent[]> {
  const cap = Math.min(Math.max(limit, 1), 100);
  const r = await tx.query<AuditRow>(
    `SELECT ${COLUMNS} FROM audit_log ORDER BY seq DESC LIMIT $1`,
    [cap],
  );
  return r.rows.map(toEvent);
}

/** The head of the tenant's chain as the database keeps it, or null while nothing has happened yet. */
export async function auditHead(tx: Tx): Promise<AuditHead | null> {
  const r = await tx.query<{ seq: string; hash: string }>('SELECT seq, hash FROM app.audit_head()');
  const row = r.rows[0];
  return row && Number(row.seq) > 0 ? { seq: Number(row.seq), hash: row.hash } : null;
}

/** Reads the chain and checks it against the head the database keeps. */
export async function verifyTenantAudit(tx: Tx): Promise<ChainVerdict> {
  const head = await auditHead(tx);
  const rows = await readAuditChain(tx);
  return verifyAuditChain(rows, head ?? undefined);
}

/** Writes the "downloaded" event. False when the artifact is not visible to the caller. */
export async function recordDownload(tx: Tx, artifactId: string): Promise<boolean> {
  if (!UUID.test(artifactId)) throw new TypeError('artifact id must be a UUID');
  const r = await tx.query<{ ok: boolean }>('SELECT app.audit_download($1) AS ok', [artifactId]);
  return r.rows[0]?.ok === true;
}
