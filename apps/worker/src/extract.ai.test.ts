import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildModelInput,
  DisabledProvider,
  type ExtractionProvider,
  RecordedProvider,
  type Recording,
  recordingKey,
  visibleOnly,
} from '@durchschlag/ai';
import { loadPrompt } from '@durchschlag/ai/node';
import { INTAKE_MIME, PLANS } from '@durchschlag/core';
import {
  convertDedupeKey,
  createDb,
  createWorkerDb,
  enqueueJob,
  getInvoice,
  hitAiLimit,
  latestExtraction,
  listAiCalls,
  registerDocument,
} from '@durchschlag/db';
import { docxFile } from '@durchschlag/ooxml/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createConvertHandler } from './convert.js';
import { createExtractHandler, type ExtractAiDeps } from './extract.js';
import { readTextModel } from './extract/text-model.js';
import type { LogFields, Logger } from './log.js';
import { createRunner, type Runner } from './runner.js';
import { createLocalStorage } from '@durchschlag/storage';
import {
  clearQueue,
  env,
  seedSandbox,
  seedTenant,
  sql,
  waitFor,
  type Seeded,
} from './test-support.js';

// The AI tiers inside the extract job (ADR-0015), against a real PostgreSQL. No key and no network: the providers are the
// disabled one and the recorded one, whose answers are written by hand. They test the pipeline (budget, storage, reuse,
// logging), not any model.
const app = createDb(env.appUrl);
const workerDb = createWorkerDb(env.workerUrl, { max: 6 });
const root = mkdtempSync(join(tmpdir(), 'durchschlag-extract-ai-'));
const storage = createLocalStorage(root);
const prompt = loadPrompt();
let tenant: Seeded;

beforeAll(async () => {
  tenant = await seedTenant('KI Test GmbH');
});
afterAll(async () => {
  await app.close();
  await workerDb.close();
  rmSync(root, { recursive: true, force: true });
});
beforeEach(async () => {
  await clearQueue();
  for (const t of [
    'ai_calls',
    'ai_reservations',
    'ai_budget_month',
    'ai_budget_day',
    'extractions',
  ])
    await sql(env.migratorUrl, `DELETE FROM ${t}`);
});
const runners: Runner[] = [];
afterEach(async () => {
  await Promise.all(runners.splice(0).map((r) => r.stop()));
});

const RENDITION = new TextEncoder().encode('%PDF-1.7\n1 0 obj<<>>endobj\n%%EOF\n');
const fakeGotenberg = (url: string) =>
  Promise.resolve(
    new URL(url).pathname === '/forms/libreoffice/convert'
      ? new Response(RENDITION)
      : Response.json({ 'document.pdf': { pages: 1, encrypted: false } }),
  );

const lines: Array<{ level: string; msg: string; fields: LogFields }> = [];
const log: Logger = (level, msg, fields = {}) => {
  lines.push({ level, msg, fields });
};
beforeEach(() => {
  lines.length = 0;
});

const LIMITS = {
  maxInputChars: 40_000,
  maxOutputTokens: 4_096,
  dailyBudgetMicros: 2_000_000,
  tenantMonthlyBudgetMicros: 1_000_000,
};

function start(ai: ExtractAiDeps | undefined, retryBaseSeconds = 60) {
  const runner = createRunner({
    db: workerDb,
    handlers: {
      convert: createConvertHandler({
        storage,
        gotenberg: { baseUrl: 'http://gotenberg.test', fetch: fakeGotenberg, attempts: 1 },
      }),
      extract: createExtractHandler({ storage, log, ...(ai ? { ai } : {}) }),
    },
    log: () => undefined,
    workerId: 'w-ai',
    concurrency: 1,
    pollMs: 20,
    leaseSeconds: 30,
    shutdownMs: 2000,
    retryBaseSeconds,
  });
  runners.push(runner);
  runner.start();
}

async function upload(bytes: Uint8Array) {
  const sha256 = randomBytes(32).toString('hex');
  const storageKey = `${tenant.tenantId}/${sha256}`;
  await storage.write(storageKey, bytes);
  return app.withTenant({ tenantId: tenant.tenantId, userId: tenant.userId }, async (tx) => {
    const doc = await registerDocument(tx, {
      sha256,
      mime: INTAKE_MIME.docx,
      sizeBytes: bytes.length,
      displayName: 'Rechnung',
      storageKey,
    });
    await enqueueJob(tx, {
      type: 'convert',
      dedupeKey: convertDedupeKey(doc.id),
      payload: { documentId: doc.id },
    });
    return doc.id;
  });
}

const inReview = (documentId: string) =>
  waitFor(
    async () => {
      const r = await sql<{ id: string; status: string }>(
        env.migratorUrl,
        'SELECT id, status FROM invoices WHERE source_document_id = $1',
        [documentId],
      );
      const row = r.rows[0];
      if (row?.status !== 'in_review') return undefined;
      return app.withTenant({ tenantId: tenant.tenantId, userId: tenant.userId }, async (tx) => ({
        invoice: await getInvoice(tx, row.id),
        extraction: await latestExtraction(tx, documentId),
        calls: await listAiCalls(tx, documentId),
      }));
    },
    20_000,
    'invoice in review',
  );

const limitHits = (documentId: string) =>
  app.withTenant({ tenantId: tenant.tenantId, userId: tenant.userId }, (tx) =>
    hitAiLimit(tx, documentId),
  );

const budget = async () => {
  const r = await sql<{ reserved: string; spent: string }>(
    env.migratorUrl,
    'SELECT coalesce(sum(reserved_micros),0)::text AS reserved, coalesce(sum(spent_micros),0)::text AS spent FROM ai_budget_day',
  );
  return { reserved: Number(r.rows[0]?.reserved), spent: Number(r.rows[0]?.spent) };
};

// --- Documents -----------------------------------------------------------------------------------------------------

const TABLE = [
  ['Summe netto', '100,00 €'],
  ['USt 7 %', '6,30 €'],
  ['USt 19 %', '1,90 €'],
  ['Gesamtbetrag', '108,20 €'],
];
/** The rules cannot read the lines: prose instead of a table. */
const messyDocx = () =>
  docxFile([
    'Bäckerei Muster GmbH · Musterstraße 1',
    'Rechnung RE-2026-0002',
    'Rechnungsdatum: 14.12.2026',
    'Für Café Beispiel GmbH, Beispielweg 2, 93049 Regensburg berechnen wir 20 Roggenbrote zu 4,50 Euro (sieben Prozent) und eine Lieferpauschale von 10 Euro (neunzehn Prozent).',
    TABLE,
    'IBAN: DE89 3704 0044 0532 0130 00',
  ]);
/** The rules read everything with confidence: no model is needed. */
const cleanDocx = () =>
  docxFile([
    'Rechnung an:',
    'Café Beispiel GmbH',
    'Beispielweg 2',
    '93049 Regensburg',
    'Rechnungsdatum: 14.12.2026',
    [
      ['Pos', 'Bezeichnung', 'Menge', 'Einheit', 'Einzelpreis', 'USt', 'Betrag'],
      ['1', 'Roggenbrot', '20', 'Stk', '4,50 €', '7 %', '90,00 €'],
      ['2', 'Lieferung', '1', 'pauschal', '10,00 €', '19 %', '10,00 €'],
    ],
    TABLE,
  ]);

const field = (value: string) => ({ value, confidence: 0.99 });
const line = (name: string, quantity: string, unitPrice: string, vatRate: string) => ({
  name: field(name),
  quantity: field(quantity),
  unitCode: field('H87'),
  unitPrice: field(unitPrice),
  vatRate: field(vatRate),
});
const GOOD = JSON.stringify({
  issueDate: field('2026-12-14'),
  buyer: { name: field('Café Beispiel GmbH'), city: field('Regensburg') },
  lines: [line('Roggenbrot', '20', '4.50', '7'), line('Lieferpauschale', '1', '10.00', '19')],
  allowances: [],
  charges: [],
});
const usage = { inputTokens: 900, outputTokens: 300, cacheWriteTokens: 0, cacheReadTokens: 0 };
const recording = (raw: string): Recording => ({ raw, usage, latencyMs: 9, synthetic: true });

/** The key under which a recorded answer to this document is found: exactly what the pipeline will send. */
async function keyFor(bytes: Uint8Array, model: string): Promise<string> {
  const read = await readTextModel(bytes, INTAKE_MIME.docx);
  if (!read.ok) throw new Error(read.code);
  const input = buildModelInput(visibleOnly(read.model).model, LIMITS.maxInputChars);
  if (!input) throw new Error('input too large');
  return recordingKey(prompt.version, model, input.document);
}

const SMALL = 'claude-haiku-5-5';
const LARGE = 'claude-sonnet-5-5';
const deps = (
  small: ExtractionProvider,
  large: ExtractionProvider,
  over: Partial<ExtractAiDeps> = {},
): ExtractAiDeps => ({
  small,
  large,
  prompt,
  limits: LIMITS,
  today: () => new Date('2026-12-17T00:00:00Z'),
  ...over,
});

describe('without a model', () => {
  it('no AI deps at all: deterministic extraction as before, no call table rows', async () => {
    const id = await upload(messyDocx());
    start(undefined);
    const { extraction, calls } = await inReview(id);
    expect(extraction?.tier).not.toMatch(/^ai_/);
    expect(calls).toEqual([]);
  });

  it('a disabled provider: the document reaches review for a person, with a code and no call', async () => {
    const id = await upload(messyDocx());
    start(deps(new DisabledProvider(), new DisabledProvider()));
    const { extraction, calls, invoice } = await inReview(id);
    expect(extraction?.tier).not.toMatch(/^ai_/);
    expect(extraction?.provenance.code).toBe('ai_unavailable');
    expect(invoice?.extraction?.lines).toEqual([]);
    expect(calls).toEqual([]);
    expect(await budget()).toEqual({ reserved: 0, spent: 0 });
  });

  it('a demo sandbox never reaches a model, also where one is configured and has the answer (ADR-0006)', async () => {
    const real = tenant;
    try {
      tenant = await seedSandbox();
      const bytes = messyDocx();
      const id = await upload(bytes);
      const small = new RecordedProvider(
        SMALL,
        new Map([[await keyFor(bytes, SMALL), recording(GOOD)]]),
      );
      start(deps(small, new RecordedProvider(LARGE, new Map())));
      const { extraction, calls } = await inReview(id);
      expect(extraction?.provenance.code).toBe('ai_unavailable');
      expect(small.totalCalls).toBe(0);
      expect(calls).toEqual([]);
    } finally {
      tenant = real;
    }
  });

  it('a complete deterministic result makes no model call at all', async () => {
    const bytes = cleanDocx();
    const id = await upload(bytes);
    const small = new RecordedProvider(SMALL, new Map());
    const large = new RecordedProvider(LARGE, new Map());
    start(deps(small, large));
    const { extraction, calls } = await inReview(id);
    expect(extraction?.tier).toBe('rules');
    expect(small.totalCalls + large.totalCalls).toBe(0);
    expect(calls).toEqual([]);
    expect(await budget()).toEqual({ reserved: 0, spent: 0 });
  });

  it('an exhausted budget is a code, not an error: the document still reaches review', async () => {
    const id = await upload(messyDocx());
    const small = new RecordedProvider(SMALL, new Map());
    start(
      deps(small, new RecordedProvider(LARGE, new Map()), {
        limits: { ...LIMITS, dailyBudgetMicros: 10 },
      }),
    );
    const { extraction, calls } = await inReview(id);
    expect(extraction?.provenance.code).toBe('ai_budget_exhausted');
    expect(small.totalCalls).toBe(0);
    expect(calls).toEqual([]);
    // The cap of the operator, not of the plan: a bigger plan would not help, so nobody is told so.
    expect(await limitHits(id)).toBe(false);
  });

  it('the budget of the plan caps the AI: Free is used up, the same use is fine on Pro (ADR-0019)', async () => {
    const used = (micros: number) =>
      sql(
        env.migratorUrl,
        `INSERT INTO ai_budget_month (tenant_id, month, reserved_micros, spent_micros)
         VALUES ($1, date_trunc('month', now() AT TIME ZONE 'UTC')::date, 0, $2)`,
        [tenant.tenantId, micros],
      );
    const bytes = messyDocx();
    await used(PLANS.free.aiBudgetMicros - 1);
    const id = await upload(bytes);
    const small = new RecordedProvider(
      SMALL,
      new Map([[await keyFor(bytes, SMALL), recording(GOOD)]]),
    );
    start(deps(small, new RecordedProvider(LARGE, new Map())));
    const { extraction } = await inReview(id);
    expect(extraction?.provenance.code).toBe('ai_budget_exhausted');
    expect(small.totalCalls).toBe(0);
    expect(await limitHits(id)).toBe(true);

    await sql(
      env.migratorUrl,
      `INSERT INTO subscriptions (tenant_id, stripe_subscription_id, plan, status, fetched_at)
       VALUES ($1, 'sub_test', 'pro', 'active', now())`,
      [tenant.tenantId],
    );
    try {
      const second = await upload(bytes);
      const { extraction: onPro } = await inReview(second);
      expect(onPro?.tier).toBe('ai_small');
      expect(small.totalCalls).toBe(1);
      expect(await limitHits(second)).toBe(false);
    } finally {
      await sql(env.migratorUrl, 'DELETE FROM subscriptions WHERE tenant_id = $1', [
        tenant.tenantId,
      ]);
    }
  });
});

describe('Tier 2 with a recorded provider', () => {
  it('fills the invoice, stores the call (synthetic, hashed, costed) and settles the budget', async () => {
    const bytes = messyDocx();
    const id = await upload(bytes);
    const small = new RecordedProvider(
      SMALL,
      new Map([[await keyFor(bytes, SMALL), recording(GOOD)]]),
    );
    start(deps(small, new RecordedProvider(LARGE, new Map())));
    const { extraction, calls, invoice } = await inReview(id);

    expect(extraction?.tier).toBe('ai_small');
    expect(invoice?.extraction?.lines.map((l) => l.name?.value)).toEqual([
      'Roggenbrot',
      'Lieferpauschale',
    ]);
    const ai = Object.entries(extraction?.provenance.fields ?? {}).filter(
      ([, f]) => f.source === 'ai',
    );
    expect(ai.length).toBeGreaterThan(8);
    expect(ai[0]?.[1]).toMatchObject({ model: SMALL, promptVersion: prompt.version });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      tier: 'ai_small',
      provider: 'recorded',
      model: SMALL,
      promptVersion: prompt.version,
      promptHash: prompt.hash,
      outcome: 'accepted',
      code: null,
      synthetic: true,
      inputTokens: 900,
      outputTokens: 300,
      redactions: 1,
    });
    expect(calls[0]?.inputHash).toMatch(/^[0-9a-f]{64}$/);
    // 900 x 0.10 + 300 x 0.50 micro-USD, counted 1 : 1 as micro-euros.
    expect(calls[0]?.costMicros).toBe(240);
    expect(await budget()).toEqual({ reserved: 0, spent: 240 });
    expect(small.totalCalls).toBe(1);
  });

  it('a bad small answer is stored as a rejection and the larger model is asked once', async () => {
    const bytes = messyDocx();
    const id = await upload(bytes);
    const bad = JSON.stringify({ ...JSON.parse(GOOD), iban: 'DE00 0000 0000 0000 0000 00' });
    const small = new RecordedProvider(
      SMALL,
      new Map([[await keyFor(bytes, SMALL), recording(bad)]]),
    );
    const large = new RecordedProvider(
      LARGE,
      new Map([[await keyFor(bytes, LARGE), recording(GOOD)]]),
    );
    start(deps(small, large));
    const { extraction, calls } = await inReview(id);
    expect(calls.map((c) => [c.tier, c.outcome, c.code])).toEqual([
      ['ai_small', 'rejected', 'schema'],
      ['ai_large', 'accepted', null],
    ]);
    expect(extraction?.tier).toBe('ai_large');
    expect(JSON.stringify(calls)).not.toContain('DE00');
    expect(calls[0]?.result).toBeNull();
  });

  it('two bad answers: the rules result stands as it was, with the code ai_rejected', async () => {
    const bytes = messyDocx();
    const id = await upload(bytes);
    const small = new RecordedProvider(
      SMALL,
      new Map([[await keyFor(bytes, SMALL), recording('not json at all')]]),
    );
    const large = new RecordedProvider(
      LARGE,
      new Map([[await keyFor(bytes, LARGE), recording('{"lines":[{"name":')]]),
    );
    start(deps(small, large));
    const { extraction, invoice, calls } = await inReview(id);
    expect(calls.map((c) => c.code)).toEqual(['invalid_json', 'invalid_json']);
    expect(extraction?.provenance.code).toBe('ai_rejected');
    expect(invoice?.extraction?.lines).toEqual([]);
    expect(extraction?.tier).not.toMatch(/^ai_/);
  });
});

describe('store before use: a crash between the call and its use costs nothing the second time', () => {
  it('the retry finds the stored answer: one provider call, one call row, one payment', async () => {
    const bytes = messyDocx();
    const id = await upload(bytes);
    const small = new RecordedProvider(
      SMALL,
      new Map([[await keyFor(bytes, SMALL), recording(GOOD)]]),
    );
    let crashed = 0;
    start(
      deps(small, new RecordedProvider(LARGE, new Map()), {
        // The call is stored; the worker "dies" before it merges and writes the extraction. The job is retried.
        afterRecord: () => {
          if (crashed++ === 0) throw new Error('simulated crash between the call and its use');
        },
      }),
      0,
    );
    const { extraction, calls } = await inReview(id);
    expect(crashed).toBe(1);
    expect(small.totalCalls).toBe(1);
    expect(calls).toHaveLength(1);
    expect(extraction?.tier).toBe('ai_small');
    expect(await budget()).toEqual({ reserved: 0, spent: 240 });
    const attempts = await sql<{ attempts: number }>(
      env.migratorUrl,
      "SELECT attempts FROM jobs WHERE type = 'extract'",
    );
    expect(attempts.rows[0]?.attempts).toBe(2);
  });
});

describe('logs', () => {
  it('carry ids, tier, tokens, cost, latency and an outcome code, and never document text, a key or an answer', async () => {
    const bytes = messyDocx();
    const id = await upload(bytes);
    const small = new RecordedProvider(
      SMALL,
      new Map([[await keyFor(bytes, SMALL), recording(GOOD)]]),
    );
    start(deps(small, new RecordedProvider(LARGE, new Map())));
    await inReview(id);
    const aiLines = lines.filter((l) => l.msg === 'ai call');
    expect(aiLines).toHaveLength(1);
    expect(aiLines[0]?.fields).toMatchObject({
      tier: 'ai_small',
      model: SMALL,
      input_tokens: 900,
      output_tokens: 300,
      cost_micros: 240,
      latency_ms: 9,
      redactions: 1,
      outcome: 'accepted',
      reused: false,
    });
    expect(aiLines[0]?.fields.job_id).toMatch(/^[0-9a-f-]{36}$/);
    const text = JSON.stringify(lines);
    for (const secret of [
      'Roggenbrot',
      'Café',
      'Beispielweg',
      'DE89',
      'Lieferpauschale',
      prompt.text.slice(0, 40),
    ])
      expect(text).not.toContain(secret);
  });
});

describe('a real kill between the call and its use', () => {
  it('SIGKILL right after the call was stored: another worker reuses the answer, nothing is paid twice', async () => {
    const bytes = messyDocx();
    const id = await upload(bytes);
    const recordings = { [await keyFor(bytes, SMALL)]: recording(GOOD) };

    // 1. A separate process runs the job, makes the (recorded) call, stores it, and kills itself with SIGKILL.
    const child = spawn(
      process.execPath,
      [join(import.meta.dirname, '..', 'dist', 'testing', 'ai-kill-child.js')],
      {
        env: {
          PATH: process.env['PATH'] ?? '',
          WORKER_DATABASE_URL: env.workerUrl,
          KILL_STORAGE_ROOT: root,
          KILL_RECORDINGS: JSON.stringify(recordings),
        },
        stdio: 'ignore',
      },
    );
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve, reject) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error('the child never reached the kill point'));
        }, 20_000);
        child.on('exit', (code, signal) => {
          clearTimeout(timer);
          resolve({ code, signal });
        });
      },
    );
    // POSIX reports SIGKILL; Windows has no signals and reports an abrupt exit with a non-zero code. Either way the
    // process did not shut down: the rows below prove it died after storing the call and before using it.
    expect(exit.signal === 'SIGKILL' || (exit.code !== null && exit.code !== 0)).toBe(true);

    // The call is in the table and paid; no extraction was written; the job is still "running" (its lease will expire).
    const rows = await sql<{ outcome: string; cost: string }>(
      env.migratorUrl,
      'SELECT outcome, cost_micros::text AS cost FROM ai_calls',
    );
    expect(rows.rows).toEqual([{ outcome: 'accepted', cost: '240' }]);
    expect((await sql(env.migratorUrl, 'SELECT 1 FROM extractions')).rowCount).toBe(0);
    expect(await budget()).toEqual({ reserved: 0, spent: 240 });

    // 2. Another worker takes the job over once the lease is gone. Its provider has NO recordings: a call would throw.
    const small = new RecordedProvider(SMALL, new Map());
    const large = new RecordedProvider(LARGE, new Map());
    start(deps(small, large), 0);
    const { extraction, calls } = await inReview(id);

    expect(small.totalCalls + large.totalCalls).toBe(0);
    expect(calls).toHaveLength(1);
    expect(extraction?.tier).toBe('ai_small');
    expect(await budget()).toEqual({ reserved: 0, spent: 240 });
    expect(lines.filter((l) => l.msg === 'ai call').map((l) => l.fields.reused)).toEqual([true]);
  }, 60_000);
});
