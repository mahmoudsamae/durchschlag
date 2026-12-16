import pg from 'pg';

import { APP_ROLE, MIGRATOR_ROLE, WORKER_ROLE } from './roles.js';

export interface BootstrapOptions {
  /** Superuser connection (local container or CI service). Never used by the application. */
  readonly adminUrl: string;
  readonly database: string;
  readonly migratorPassword: string;
  readonly appPassword: string;
  readonly workerPassword: string;
}

const DATABASE_NAME = /^[a-z][a-z0-9_]{0,62}$/;

function checkName(database: string): void {
  if (!DATABASE_NAME.test(database)) throw new Error(`invalid database name: ${database}`);
}

function withDatabase(adminUrl: string, database: string): string {
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

/**
 * Creates (or brings up to date) the two roles and the database. Idempotent; runs as superuser.
 *  - durchschlag_migrator: owns the schema, runs migrations. BYPASSRLS so that the SECURITY DEFINER membership
 *    function it owns can read memberships under FORCE ROW LEVEL SECURITY (ADR-0008). As the table owner it could
 *    disable RLS anyway, so BYPASSRLS adds no power.
 *  - durchschlag_app: runtime role. NOBYPASSRLS, NOINHERIT, not superuser, owns nothing, member of no role.
 *  - durchschlag_worker: same attributes; the job worker (ADR-0012).
 */
export async function bootstrap(options: BootstrapOptions): Promise<void> {
  checkName(options.database);
  const admin = new pg.Client({ connectionString: options.adminUrl });
  await admin.connect();
  try {
    const roles: ReadonlyArray<readonly [string, string, string]> = [
      [
        MIGRATOR_ROLE,
        'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS',
        options.migratorPassword,
      ],
      [
        APP_ROLE,
        'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT',
        options.appPassword,
      ],
      [
        WORKER_ROLE,
        'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT',
        options.workerPassword,
      ],
    ];
    for (const [role, attributes, password] of roles) {
      const exists = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
      if (exists.rowCount === 0) await admin.query(`CREATE ROLE ${admin.escapeIdentifier(role)}`);
      await admin.query(
        `ALTER ROLE ${admin.escapeIdentifier(role)} WITH ${attributes} PASSWORD ${admin.escapeLiteral(password)}`,
      );
    }
    // Neither runtime role must ever be able to become the migrator.
    for (const runtimeRole of [APP_ROLE, WORKER_ROLE]) {
      const membership = await admin.query(
        `SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles u ON u.oid = m.member
         WHERE r.rolname = $1 AND u.rolname = $2`,
        [MIGRATOR_ROLE, runtimeRole],
      );
      if ((membership.rowCount ?? 0) > 0) {
        await admin.query(
          `REVOKE ${admin.escapeIdentifier(MIGRATOR_ROLE)} FROM ${admin.escapeIdentifier(runtimeRole)}`,
        );
      }
    }

    const db = admin.escapeIdentifier(options.database);
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      options.database,
    ]);
    if (exists.rowCount === 0) {
      await admin.query(`CREATE DATABASE ${db} OWNER ${admin.escapeIdentifier(MIGRATOR_ROLE)}`);
    }
    await admin.query(`REVOKE ALL ON DATABASE ${db} FROM PUBLIC`);
    await admin.query(
      `GRANT CONNECT ON DATABASE ${db} TO ${admin.escapeIdentifier(MIGRATOR_ROLE)}, ${admin.escapeIdentifier(APP_ROLE)}, ${admin.escapeIdentifier(WORKER_ROLE)}`,
    );
  } finally {
    await admin.end();
  }

  // Inside the database: nobody but the migrator may create objects in `public`.
  const inside = new pg.Client({
    connectionString: withDatabase(options.adminUrl, options.database),
  });
  await inside.connect();
  try {
    await inside.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
    await inside.query(`ALTER SCHEMA public OWNER TO ${inside.escapeIdentifier(MIGRATOR_ROLE)}`);
  } finally {
    await inside.end();
  }
}

/** Drops a database even if connections are still open (tests only). */
export async function dropDatabase(adminUrl: string, database: string): Promise<void> {
  checkName(database);
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(database)} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
}
