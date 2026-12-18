import { TenantMasterDataSchema } from '@durchschlag/core';
import pg from 'pg';

// Demo data, not schema: migrations hold the schema, this seed holds the one demo tenant that the upload demo uses
// until accounts exist (session 7). Idempotent (ON CONFLICT DO NOTHING). Run by dev, CI and the demo deployment on
// purpose (`db:seed:demo`); production never runs it automatically. Fictitious data only.

/** The demo tenant. Fixed, so the web app can address it without a login. */
export const DEMO_TENANT_ID = '0d5c1a9e-0000-4000-8000-000000000001';
/** The demo user, owner of the demo tenant. There is no users table yet: it is a membership only. */
export const DEMO_USER_ID = '0d5c1a9e-0000-4000-8000-000000000002';
export const DEMO_TENANT_NAME = 'Demo-Mandant Muster GmbH (fiktiv)';
/** The demo user has an address nobody can receive mail at (`.invalid`, RFC 2606): it cannot sign in. */
export const DEMO_USER_EMAIL = 'demo@durchschlag.invalid';

/** Seller identity and payment details of the demo tenant (fictitious). The review reads them from the database. */
export const DEMO_MASTER_DATA = TenantMasterDataSchema.parse({
  seller: {
    name: 'Demo-Mandant Muster GmbH',
    address: {
      street: 'Beispielallee 7',
      postalCode: '93047',
      city: 'Regensburg',
      country: 'DE',
    },
    vatId: 'DE123456788',
    email: 'rechnung@demo-mandant.example',
  },
  payment: {
    meansCode: '58',
    iban: 'DE89370400440532013000',
    bic: 'COBADEFFXXX',
    paymentTerms: 'Zahlbar innerhalb von 14 Tagen ohne Abzug.',
  },
  contact: { name: 'Max Muster', phone: '+49 941 5550100', email: 'rechnung@demo-mandant.example' },
});

/** Inserts the demo tenant and its owner membership if they are missing. Runs as the migrator (owner, bypasses RLS). */
export async function seedDemo(migratorUrl: string): Promise<{ created: boolean }> {
  const client = new pg.Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      'INSERT INTO users (id, email) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
      [DEMO_USER_ID, DEMO_USER_EMAIL],
    );
    const tenant = await client.query(
      'INSERT INTO tenants (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
      [DEMO_TENANT_ID, DEMO_TENANT_NAME],
    );
    await client.query(
      `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'owner')
       ON CONFLICT DO NOTHING`,
      [DEMO_TENANT_ID, DEMO_USER_ID],
    );
    await client.query(
      `INSERT INTO tenant_master_data (tenant_id, master) VALUES ($1, $2) ON CONFLICT (tenant_id) DO NOTHING`,
      [DEMO_TENANT_ID, JSON.stringify(DEMO_MASTER_DATA)],
    );
    // A development database from before accounts has a demo membership without a user: with the user in place the
    // foreign key of memberships can be validated (migration 0008 left it NOT VALID). Fails if other rows are orphaned.
    const open = await client.query(
      `SELECT 1 FROM pg_constraint WHERE conname = 'memberships_user_fk' AND NOT convalidated`,
    );
    if (open.rowCount === 1)
      await client.query('ALTER TABLE memberships VALIDATE CONSTRAINT memberships_user_fk');
    await client.query('COMMIT');
    return { created: tenant.rowCount === 1 };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}
