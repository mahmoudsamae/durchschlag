import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { signIn, sql, startStack } from './stack.mjs';

// node load/run.mjs <path of the k6 binary>
// Builds a throwaway installation, runs load.js against it, prints the job times and removes everything again.

const k6 = process.argv[2];
if (!k6) throw new Error('usage: node load/run.mjs <path of the k6 binary>');

const stack = await startStack({ port: 3102, list: true });
try {
  const tenant = await sql(stack.migratorUrl, 'SELECT tenant_id FROM invoices LIMIT 1');
  const { secret } = await signIn(stack.migratorUrl, tenant.rows[0].tenant_id);
  const result = spawnSync(
    k6,
    ['run', '--quiet', '--no-usage-report', fileURLToPath(new URL('./load.js', import.meta.url))],
    { stdio: 'inherit', env: { ...process.env, BASE_URL: stack.baseUrl, SESSION: secret } },
  );
  const jobs = await sql(
    stack.migratorUrl,
    `SELECT type, status, count(*)::int AS jobs,
            round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM finished_at - started_at) * 1000)) AS p50_ms,
            round(percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM finished_at - started_at) * 1000)) AS p95_ms,
            round(percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM started_at - created_at) * 1000)) AS wait_p95_ms
       FROM jobs GROUP BY type, status ORDER BY type`,
  );
  console.table(jobs.rows);
  process.exitCode = result.status ?? 1;
} finally {
  await stack.stop();
}
