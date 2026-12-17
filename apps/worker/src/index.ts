// Public surface of @durchschlag/worker (used by its tests and, later, by pipeline handlers). The process entry
// point is main.ts.

export const PACKAGE_NAME = '@durchschlag/worker';

export { readConfig } from './config.js';
export type { WorkerConfig } from './config.js';
export { createNoopHandler, defaultHandlers, errorCode, JobError } from './handlers.js';
export type { HandlerRegistry, JobHandler, JobHandlerContext } from './handlers.js';
export { stdoutLogger } from './log.js';
export type { LogFields, Logger, LogLevel } from './log.js';
export { createRunner } from './runner.js';
export type { Runner, RunnerOptions } from './runner.js';
export { readTextModel } from './extract/text-model.js';
export type { ReadResult } from './extract/text-model.js';
