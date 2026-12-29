import { createStripeGateway } from '@durchschlag/billing';
import { loadPrompt, selectProviders } from '@durchschlag/ai/node';
import { SESSION_IDLE_SECONDS } from '@durchschlag/core';
import { createMailDb, createWorkerDb } from '@durchschlag/db';
import { buildEInvoice, localServices } from '@durchschlag/einvoice';

import { createBillingSyncHandler } from './billing.js';
import { readConfig } from './config.js';
import { createConvertHandler } from './convert.js';
import { createExtractHandler } from './extract.js';
import { defaultHandlers } from './handlers.js';
import { beat } from './heartbeat.js';
import { createIncomingValidateHandler } from './incoming-validate.js';
import { createReceiveHandler } from './receive.js';
import { stdoutLogger } from './log.js';
import { cleanupMode, runStorageCleanup } from './cleanup.js';
import { runDemoCleanup } from './demo-cleanup.js';
import { createExportHandler } from './export.js';
import { createRenderHandler } from './render.js';
import { createValidateHandler } from './validate.js';
import { mailpitSender, runMailCycle } from './mail.js';
import { createRunner } from './runner.js';
import { createLocalStorage } from '@durchschlag/storage';

// Entry point: `node dist/main.js`. Settings from the environment (see config.ts);
// `pnpm --filter @durchschlag/worker start` loads the root .env first.
// SIGTERM and SIGINT stop claiming, let running jobs finish for WORKER_SHUTDOWN_MS, release the rest, then exit.

function main(): void {
  const config = readConfig();
  const db = createWorkerDb(config.databaseUrl, { max: config.concurrency + 2 });
  const storage = createLocalStorage(config.storageDir);
  // AI is off unless a key is set AND AI_ENABLED=1 (ADR-0015). The start-up line says why, with a fixed word.
  const providers = selectProviders({
    apiKey: config.ai.apiKey,
    enabled: config.ai.enabled,
    smallModel: config.ai.smallModel,
    largeModel: config.ai.largeModel,
    timeoutMs: config.ai.timeoutMs,
  });
  stdoutLogger('info', 'ai tiers', {
    worker_id: config.workerId,
    status: providers.enabled ? 'enabled' : 'disabled',
    code: providers.reason,
  });
  // KoSIT, Mustang and Gotenberg of the local stack (compose.yaml, 127.0.0.1 only). Validation and rendering wait up
  // to 60 s for a service: a cold PDF/A conversion is slow on the 1 OCPU server.
  const services = {
    ...localServices({ timeoutMs: 60_000 }),
    gotenberg: { baseUrl: config.gotenbergUrl, timeoutMs: 60_000 },
  };
  // Stripe, test mode only (ADR-0019): reads customers and subscriptions, nothing else. Off without a key.
  const stripe = config.stripeKey ? createStripeGateway(config.stripeKey) : undefined;
  stdoutLogger('info', 'billing', {
    worker_id: config.workerId,
    status: stripe ? 'enabled' : 'disabled',
  });
  const runner = createRunner({
    db,
    handlers: defaultHandlers({
      noopDelayMs: config.noopDelayMs,
      convert: createConvertHandler({ storage, gotenberg: { baseUrl: config.gotenbergUrl } }),
      validate: createValidateHandler({ build: buildEInvoice, services }),
      render_artifacts: createRenderHandler({ build: buildEInvoice, services, storage }),
      export: createExportHandler({ storage }),
      billing_sync: createBillingSyncHandler(stripe),
      receive: createReceiveHandler({ storage }),
      incoming_validate: createIncomingValidateHandler({ storage, kosit: services.kosit }),
      extract: createExtractHandler({
        storage,
        log: stdoutLogger,
        ai: {
          small: providers.small,
          large: providers.large,
          prompt: loadPrompt(),
          limits: config.ai,
        },
      }),
    }),
    log: stdoutLogger,
    workerId: config.workerId,
    concurrency: config.concurrency,
    pollMs: config.pollMs,
    leaseSeconds: config.leaseSeconds,
    shutdownMs: config.shutdownMs,
    retryBaseSeconds: config.retryBaseSeconds,
  });

  // Mail of the outbox (sign-in links, invitations) and housekeeping of the account tables (ADR-0016).
  const mailDb = createMailDb(config.databaseUrl, { max: 2 });
  const sender =
    config.mail.sender === 'mailpit'
      ? mailpitSender({ baseUrl: config.mail.mailpitUrl })
      : undefined;
  stdoutLogger('info', 'mail', {
    worker_id: config.workerId,
    status: sender ? 'enabled' : 'disabled',
    code: config.mail.sender,
  });
  let mailBusy = false;
  const mailTimer = setInterval(() => {
    if (mailBusy || !sender) return;
    mailBusy = true;
    void runMailCycle({
      db: mailDb,
      sender,
      workerId: config.workerId,
      baseUrl: config.mail.baseUrl,
      log: stdoutLogger,
    })
      .catch((error: unknown) => {
        stdoutLogger('error', 'mail cycle failed', {
          worker_id: config.workerId,
          code: error instanceof Error ? error.name : 'Error',
        });
      })
      .finally(() => {
        mailBusy = false;
      });
  }, config.mail.pollMs);
  const purgeTimer = setInterval(
    () => {
      void mailDb.purgeExpired(SESSION_IDLE_SECONDS).catch(() => undefined);
    },
    10 * 60 * 1000,
  );
  const cleanup = cleanupMode();
  stdoutLogger('info', 'storage cleanup', {
    worker_id: config.workerId,
    status: cleanup === 'off' ? 'disabled' : 'enabled',
    code: cleanup,
  });
  const cleanupTimer = setInterval(
    () => {
      void runStorageCleanup({
        db,
        mode: cleanup,
        log: stdoutLogger,
        workerId: config.workerId,
      }).catch(() => undefined);
    },
    10 * 60 * 1000,
  );

  // Expired demo sandboxes (ADR-0006): always on, there is no other way they end. One round at a time.
  let demoRound: Promise<unknown> | undefined;
  const demoTimer = setInterval(() => {
    demoRound ??= runDemoCleanup({
      db,
      root: config.storageDir,
      workerId: config.workerId,
      log: stdoutLogger,
    })
      .catch((error: unknown) => {
        stdoutLogger('error', 'demo cleanup failed', {
          worker_id: config.workerId,
          code: error instanceof Error ? error.name : 'Error',
        });
      })
      .finally(() => {
        demoRound = undefined;
      });
  }, 60 * 1000);

  // Dead man's switch (ADR-0022): once shortly after the start, then every minute.
  const { heartbeatUrl } = config;
  stdoutLogger('info', 'heartbeat', {
    worker_id: config.workerId,
    status: heartbeatUrl ? 'enabled' : 'disabled',
  });
  const callHome = (): void => {
    if (heartbeatUrl)
      void beat({
        url: heartbeatUrl,
        sinceContact: runner.sinceContact,
        workerId: config.workerId,
        log: stdoutLogger,
      });
  };
  const firstBeat = setTimeout(callHome, 5_000);
  const beatTimer = setInterval(callHome, 60_000);

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    stdoutLogger('info', 'signal received', { worker_id: config.workerId, code: signal });
    clearInterval(mailTimer);
    clearInterval(purgeTimer);
    clearInterval(cleanupTimer);
    clearInterval(demoTimer);
    clearTimeout(firstBeat);
    clearInterval(beatTimer);
    void runner
      .stop()
      .then(() => demoRound)
      .then(() => Promise.all([db.close(), mailDb.close()]))
      .then(() => {
        process.exitCode = 0;
      })
      .catch(() => {
        process.exitCode = 1;
      });
  };
  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    shutdown('SIGINT');
  });

  runner.start();
}

try {
  main();
} catch (error) {
  // Configuration errors name a key, never a value.
  console.error(error instanceof Error ? error.message : 'worker failed to start');
  process.exitCode = 1;
}
