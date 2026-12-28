// A process for the kill test of the demo cleanup (apps/worker/src/demo-cleanup.test.ts). NEVER used in production.
//
// It runs the real cleanup against the test database and kills ITSELF with SIGKILL right after the step in KILL_AT.
//
// Environment (all set by the test): WORKER_DATABASE_URL, KILL_STORAGE_ROOT, KILL_AT.

import { createWorkerDb } from '@durchschlag/db';

import { runDemoCleanup } from '../demo-cleanup.js';

const need = (key: string): string => {
  const v = process.env[key];
  if (!v) throw new Error(`${key} is not set`);
  return v;
};

const at = need('KILL_AT');
await runDemoCleanup({
  db: createWorkerDb(need('WORKER_DATABASE_URL'), { max: 2 }),
  root: need('KILL_STORAGE_ROOT'),
  workerId: 'w-demo-doomed',
  log: () => undefined,
  // A short lease: after the kill another worker may take over within seconds.
  leaseSeconds: 2,
  after: (step) => {
    if (step === at) process.kill(process.pid, 'SIGKILL');
  },
});
