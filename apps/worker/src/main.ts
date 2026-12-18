import { loadPrompt, selectProviders } from '@durchschlag/ai/node';
import { createWorkerDb } from '@durchschlag/db';

import { readConfig } from './config.js';
import { createConvertHandler } from './convert.js';
import { createExtractHandler } from './extract.js';
import { defaultHandlers } from './handlers.js';
import { stdoutLogger } from './log.js';
import { createRunner } from './runner.js';
import { createWorkerStorage } from './storage.js';

// Entry point: `node dist/main.js`. Settings from the environment (see config.ts).
// SIGTERM and SIGINT stop claiming, let running jobs finish for WORKER_SHUTDOWN_MS, release the rest, then exit.

function main(): void {
  const config = readConfig();
  const db = createWorkerDb(config.databaseUrl, { max: config.concurrency + 2 });
  const storage = createWorkerStorage(config.storageDir);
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
  const runner = createRunner({
    db,
    handlers: defaultHandlers({
      noopDelayMs: config.noopDelayMs,
      convert: createConvertHandler({ storage, gotenberg: { baseUrl: config.gotenbergUrl } }),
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

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    stdoutLogger('info', 'signal received', { worker_id: config.workerId, code: signal });
    void runner
      .stop()
      .then(() => db.close())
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
