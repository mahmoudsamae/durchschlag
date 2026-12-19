// A worker process for the kill test of the AI tiers (apps/worker/src/extract.ai.test.ts). NEVER used in production.
//
// It runs the real runner with the real convert and extract handlers against the test database, with a RECORDED provider
// (answers written by hand, no key, no network). Right after the first model call has been stored it kills ITSELF with
// SIGKILL: the crash happens between the call and its use, with no chance to clean up. The test then starts another
// worker and checks that the stored answer is reused and nothing is paid twice.
//
// Environment (all set by the test): WORKER_DATABASE_URL, KILL_STORAGE_ROOT, KILL_RECORDINGS (JSON: key → Recording).

import { type Recording, RecordedProvider } from '@durchschlag/ai';
import { loadPrompt } from '@durchschlag/ai/node';
import { createWorkerDb } from '@durchschlag/db';

import { createConvertHandler } from '../convert.js';
import { createExtractHandler } from '../extract.js';
import { createRunner } from '../runner.js';
import { createLocalStorage } from '@durchschlag/storage';

const need = (key: string): string => {
  const v = process.env[key];
  if (!v) throw new Error(`${key} is not set`);
  return v;
};

const RENDITION = new TextEncoder().encode('%PDF-1.7\n1 0 obj<<>>endobj\n%%EOF\n');
const fakeGotenberg = (url: string) =>
  Promise.resolve(
    new URL(url).pathname === '/forms/libreoffice/convert'
      ? new Response(RENDITION)
      : Response.json({ 'document.pdf': { pages: 1, encrypted: false } }),
  );

const recordings = new Map(
  Object.entries(JSON.parse(need('KILL_RECORDINGS')) as Record<string, Recording>),
);
const db = createWorkerDb(need('WORKER_DATABASE_URL'), { max: 4 });
const storage = createLocalStorage(need('KILL_STORAGE_ROOT'));

createRunner({
  db,
  handlers: {
    convert: createConvertHandler({
      storage,
      gotenberg: { baseUrl: 'http://gotenberg.test', fetch: fakeGotenberg, attempts: 1 },
    }),
    extract: createExtractHandler({
      storage,
      ai: {
        small: new RecordedProvider('claude-haiku-5-5', recordings),
        large: new RecordedProvider('claude-sonnet-5-5', new Map()),
        prompt: loadPrompt(),
        limits: {
          maxInputChars: 40_000,
          maxOutputTokens: 4_096,
          dailyBudgetMicros: 2_000_000,
          tenantMonthlyBudgetMicros: 1_000_000,
        },
        today: () => new Date('2026-12-17T00:00:00Z'),
        // The call is stored. Die now, without a handler, a flush or a goodbye.
        afterRecord: () => {
          process.kill(process.pid, 'SIGKILL');
        },
      },
    }),
  },
  log: () => undefined,
  workerId: 'w-ai-doomed',
  concurrency: 1,
  pollMs: 20,
  // A short lease: after the kill another worker may take the job over within seconds.
  leaseSeconds: 2,
  shutdownMs: 500,
  retryBaseSeconds: 0,
}).start();
