import pg from 'pg';

// Server-side database access (ADR-0008). The only way to run a query is inside `withTenant`: a transaction whose
// tenant and user context is set with set_config(..., true), the parameterized form of SET LOCAL. Policies read the
// context; without it every table looks empty. No pool or client is exported.

export interface TenantContext {
  readonly tenantId: string;
  readonly userId: string;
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
  close(): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A database handle for one connection string (the runtime role, durchschlag_app). */
export function createDb(connectionString: string, options: { max?: number } = {}): Db {
  const pool = new pg.Pool({ connectionString, max: options.max ?? 10 });

  return {
    async withTenant<T>(context: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
      if (!UUID.test(context.tenantId) || !UUID.test(context.userId)) {
        throw new TypeError('withTenant needs a tenantId and a userId that are UUIDs');
      }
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
          "SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)",
          [context.tenantId, context.userId],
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

/** Closes the shared handle (graceful shutdown). */
export async function closeDb(): Promise<void> {
  const db = shared;
  shared = undefined;
  await db?.close();
}
