import pg from 'pg';

/** Puts a company on Pro the way the database would look after a sync. For tests whose subject is not the limit. */
export async function makePro(
  migratorUrl: string,
  tenantId: string | null,
  over: { readonly status?: string; readonly pastDueDays?: number } = {},
): Promise<void> {
  const client = new pg.Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO subscriptions (tenant_id, stripe_subscription_id, plan, status, past_due_since, fetched_at)
       VALUES ($1, 'sub_test', 'pro', $2, now() - make_interval(days => $3::int), now())
       ON CONFLICT (tenant_id) DO UPDATE SET status = EXCLUDED.status, past_due_since = EXCLUDED.past_due_since`,
      [tenantId, over.status ?? 'active', over.pastDueDays ?? null],
    );
  } finally {
    await client.end();
  }
}
