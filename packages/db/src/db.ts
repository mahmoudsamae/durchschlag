import pg from 'pg';

// Server-side database access (ADR-0008). The only way to run a query is inside `withTenant`: a transaction whose
// tenant and user context is set with set_config(..., true), the parameterized form of SET LOCAL. Policies read the
// context; without it every table looks empty. No pool or client is exported.

export interface TenantContext {
  readonly tenantId: string;
  readonly userId: string;
  /** The id of the request (32 hex characters): jobs made in this transaction carry it. Anything else is ignored. */
  readonly traceId?: string | undefined;
}

/** The transaction handle passed to the callback. It refuses to work once the transaction has ended. */
export interface Tx {
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<pg.QueryResult<R>>;
}

export interface Db {
  withTenant<T>(context: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /**
   * A transaction for a signed-in user who works outside any tenant (onboarding, the list of their companies, sign
   * out). The user id must come from a validated session, never from a request. Tenant tables look empty.
   */
  withUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** A transaction with no user and no tenant: sign-in, invitation and session lookup (`auth.*` functions only). */
  withAnonymous<T>(fn: (tx: Tx) => Promise<T>, traceId?: string): Promise<T>;
  close(): Promise<void>;
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One transaction on a pooled connection with its context settings applied by set_config(..., true) (transaction
 * local). Shared by `withTenant` and the worker's `withJob`; not exported from the package.
 */
export async function inTransaction<T>(
  pool: pg.Pool,
  settings: ReadonlyArray<readonly [name: string, value: string]>,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let open = true;
  const tx: Tx = {
    query: (text, values) => {
      if (!open)
        return Promise.reject(
          new Error('this transaction has ended; use the tx inside its callback only'),
        );
      return client.query(text, values ? [...values] : undefined);
    },
  };
  let broken = false;
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT ${settings.map((_, i) => `set_config($${String(2 * i + 1)}, $${String(2 * i + 2)}, true)`).join(', ')}`,
      settings.flat(),
    );
    const result = await fn(tx);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      broken = true; // the connection is unusable: destroy it instead of returning it to the pool
    }
    throw error;
  } finally {
    open = false;
    client.release(broken);
  }
}

/** A database handle for one connection string (the runtime role, durchschlag_app). */
export function createDb(connectionString: string, options: { max?: number } = {}): Db {
  const pool = new pg.Pool({ connectionString, max: options.max ?? 10 });

  return {
    withTenant<T>(context: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
      if (!UUID.test(context.tenantId) || !UUID.test(context.userId)) {
        return Promise.reject(
          new TypeError('withTenant needs a tenantId and a userId that are UUIDs'),
        );
      }
      return inTransaction(
        pool,
        [
          ['app.tenant_id', context.tenantId],
          ['app.user_id', context.userId],
          ['app.trace_id', context.traceId ?? ''],
        ],
        fn,
      );
    },
    withUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
      if (!UUID.test(userId))
        return Promise.reject(new TypeError('withUser needs a userId that is a UUID'));
      return inTransaction(
        pool,
        [
          ['app.tenant_id', ''],
          ['app.user_id', userId],
        ],
        fn,
      );
    },
    withAnonymous<T>(fn: (tx: Tx) => Promise<T>, traceId?: string): Promise<T> {
      return inTransaction(
        pool,
        [
          ['app.tenant_id', ''],
          ['app.user_id', ''],
          ['app.trace_id', traceId ?? ''],
        ],
        fn,
      );
    },
    close: () => pool.end(),
  };
}

let shared: Db | undefined;

/** `withTenant` on the shared handle for DATABASE_URL (the runtime role). */
export function withTenant<T>(context: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (shared === undefined) {
    const url = process.env['DATABASE_URL'];
    if (!url) throw new Error('DATABASE_URL is not set (connection of the role durchschlag_app)');
    shared = createDb(url);
  }
  return shared.withTenant(context, fn);
}

/** The shared handle for DATABASE_URL, for the account functions (`withUser`, `withAnonymous`). */
export function sharedDb(): Db {
  if (shared === undefined) {
    const url = process.env['DATABASE_URL'];
    if (!url) throw new Error('DATABASE_URL is not set (connection of the role durchschlag_app)');
    shared = createDb(url);
  }
  return shared;
}

/** Closes the shared handle (graceful shutdown). */
export async function closeDb(): Promise<void> {
  const db = shared;
  shared = undefined;
  await db?.close();
}
