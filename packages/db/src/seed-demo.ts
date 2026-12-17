import pg from 'pg';

// Demo data, not schema: migrations hold the schema, this seed holds the one demo tenant that the upload demo uses
// until accounts exist (session 7). Idempotent (ON CONFLICT DO NOTHING). Run by dev, CI and the demo deployment on
// purpose (`db:seed:demo`); production never runs it automatically. Fictitious data only.

/** The demo tenant. Fixed, so the web app can address it without a login. */
export const DEMO_TENANT_ID = '0d5c1a9e-0000-4000-8000-000000000001';
/** The demo user, owner of the demo tenant. There is no users table yet: it is a membership only. */
export const DEMO_USER_ID = '0d5c1a9e-0000-4000-8000-000000000002';
export const DEMO_TENANT_NAME = 'Demo-Mandant Muster GmbH (fiktiv)';

/** Inserts the demo tenant and its owner membership if they are missing. Runs as the migrator (owner, bypasses RLS). */
export async function seedDemo(migratorUrl: string): Promise<{ created: boolean }> {
  const client = new pg.Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    const tenant = await client.query(
      'INSERT INTO tenants (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
      [DEMO_TENANT_ID, DEMO_TENANT_NAME],
    );
    await client.query(
      `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'owner')
       ON CONFLICT DO NOTHING`,
      [DEMO_TENANT_ID, DEMO_USER_ID],
    );
    await client.query('COMMIT');
    return { created: tenant.rowCount === 1 };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}
