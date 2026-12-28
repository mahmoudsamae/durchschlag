import {
  type AiRun,
  DisabledProvider,
  emptyExtraction,
  ENGINE_VERSION,
  type ExtractionProvider,
  extractDeterministic,
  fingerprintOf,
  printedNumberOf,
  type PromptSpec,
  runAiTiers,
  TemplateMappingSchema,
} from '@durchschlag/ai';
import {
  type ExtractionErrorCode,
  INTAKE_LIMITS,
  type InvoiceState,
  isExtractionErrorCode,
  type TextModel,
  transition,
} from '@durchschlag/core';
import {
  demoSandbox,
  findTemplate,
  insertExtraction,
  intakeInvoiceOf,
  latestExtraction,
  readDocument,
  setInvoiceExtraction,
  setInvoicePrintedNumber,
  setInvoiceStatus,
} from '@durchschlag/db';

import { createDbAiStore } from './ai-store.js';
import type { AiConfig } from './config.js';
import { readTextModel } from './extract/text-model.js';
import type { Logger } from './log.js';
import type { PdfReadOptions } from './extract/pdf.js';
import { JobError, type JobHandler } from './handlers.js';
import type { FileStore } from '@durchschlag/storage';

// Job `extract` (ADR-0014): follows `convert`. Deterministic only, no model call:
//   Tier 0  an extraction of this document exists (same bytes, same tenant = same document): reuse it;
//   Tier 1b a template of this tenant matches the layout fingerprint: apply it (rules fill the rest);
//   Tier 1a rules;
//   Tier 2/3 (ADR-0015) only when the rules leave a required field missing or low-confidence or the totals do not
//           reconcile, and only when an AI provider is configured: the small model, then once the larger one;
//   Tier 4  nothing readable (no text layer, a limit, a broken file), or no model available: an empty or partial
//           extraction with its code.
// Every outcome reaches `in_review`: a person always confirms, and a document the rules cannot read is typed in.
//
// Idempotent: the extraction row is appended once per run that computed one, a rerun reuses it (Tier 0), the
// invoice is updated and moved by compare-and-set in one transaction.

export { ENGINE_VERSION };

export interface ExtractAiDeps {
  /** A provider that says `disabled` (the default) makes the tiers a no-op: the document goes to a person. */
  readonly small: ExtractionProvider;
  readonly large: ExtractionProvider;
  readonly prompt: PromptSpec;
  readonly limits: Pick<
    AiConfig,
    'maxInputChars' | 'maxOutputTokens' | 'dailyBudgetMicros' | 'tenantMonthlyBudgetMicros'
  >;
  /** Clock for the date checks. */
  readonly today?: () => Date;
  /** Test hook: runs right after a call was stored, standing in for a crash between the call and its use. */
  readonly afterRecord?: Parameters<typeof createDbAiStore>[0]['afterRecord'];
}

export interface ExtractDeps {
  readonly storage: FileStore;
  readonly pdf?: Omit<PdfReadOptions, 'signal'>;
  /** The model tiers. Absent: deterministic extraction only (ADR-0014). */
  readonly ai?: ExtractAiDeps;
  /** Logs AI calls: ids, tier, tokens, cost, latency, outcome codes. Never document text, prompts or answers. */
  readonly log?: Logger;
}

const NO_AI = new DisabledProvider();

function nextEvent(state: InvoiceState) {
  switch (state) {
    case 'extracting':
      return { type: 'extraction_succeeded' } as const;
    case 'extracted':
      return { type: 'start_review' } as const;
    default:
      return null;
  }
}

export function createExtractHandler(deps: ExtractDeps): JobHandler {
  return async (job) => {
    const { payload, signal } = job;
    const withJob = <T>(fn: Parameters<typeof job.withJob<T>>[0]) => job.withJob(fn);
    const documentId = payload['documentId'];
    if (!documentId) throw new JobError('payload_invalid', false);

    const found = await withJob(async (tx) => ({
      document: await readDocument(tx, documentId),
      invoice: await intakeInvoiceOf(tx, documentId),
      cached: await latestExtraction(tx, documentId, { withTextModel: true }),
      demo: (await demoSandbox(tx)) !== null,
    }));
    if (!found.document) throw new JobError('document_missing', false);
    if (!found.invoice) throw new JobError('invoice_missing', false);
    if (nextEvent(found.invoice.status) === null) return; // already in review (or past it): nothing to do

    let result = found.cached?.result;
    let printed = found.cached?.textModel ? printedNumberOf(found.cached.textModel) : null;
    if (!found.cached) {
      const started = performance.now();
      const bytes = await deps.storage.read(
        found.document.storageKey,
        INTAKE_LIMITS.maxUploadBytes,
      );
      if (!bytes) throw new JobError('file_missing', false);
      const read = await readTextModel(bytes, found.document.mime, { ...deps.pdf, signal });
      if (signal.aborted) throw new JobError('aborted');
      const readMs = performance.now() - started;

      let model: TextModel | null = null;
      let templateId: string | null = null;
      let extraction;
      let templateMs = 0;
      if (read.ok) {
        model = read.model;
        const fingerprint = fingerprintOf(model);
        const t = performance.now();
        const template = fingerprint ? await withJob((tx) => findTemplate(tx, fingerprint)) : null;
        // A stored mapping is data like any other: validated before use, ignored when it does not fit.
        const mapping = template ? TemplateMappingSchema.safeParse(template.mapping) : null;
        templateMs = performance.now() - t;
        extraction = extractDeterministic(model, mapping?.success ? mapping.data : null);
        printed = printedNumberOf(model);
        if (extraction.provenance.tier === 'template' && template) templateId = template.id;
      } else {
        const code: ExtractionErrorCode = isExtractionErrorCode(read.code)
          ? read.code
          : 'text_model_malformed';
        extraction = emptyExtraction(code);
      }
      // Tiers 2 and 3. No transaction is open here: the store opens short ones around the model call (ai-store.ts).
      let aiRun: AiRun | null = null;
      const aiStarted = performance.now();
      // `signal.aborted` was narrowed to false by the check above; the job may have been aborted since.
      const aborted = () => signal.aborted;
      if (model && deps.ai && !aborted()) {
        const ai = deps.ai;
        aiRun = await runAiTiers(extraction, model, {
          // A demo sandbox never reaches a model, whatever this installation is configured for (ADR-0006).
          small: found.demo ? NO_AI : ai.small,
          large: found.demo ? NO_AI : ai.large,
          prompt: ai.prompt,
          maxInputChars: ai.limits.maxInputChars,
          maxOutputTokens: ai.limits.maxOutputTokens,
          today: (ai.today ?? (() => new Date()))(),
          signal,
          store: createDbAiStore({
            withJob,
            documentId,
            tenantMonthCapMicros: ai.limits.tenantMonthlyBudgetMicros,
            globalDayCapMicros: ai.limits.dailyBudgetMicros,
            ...(ai.afterRecord ? { afterRecord: ai.afterRecord } : {}),
          }),
        });
        for (const c of aiRun.calls) {
          deps.log?.('info', 'ai call', {
            job_id: job.jobId,
            trace_id: job.traceId,
            tier: c.tier,
            model: c.model,
            input_tokens: c.usage.inputTokens,
            output_tokens: c.usage.outputTokens,
            cost_micros: c.costMicros,
            latency_ms: c.latencyMs,
            redactions: c.redactions,
            outcome: c.outcome,
            ...(c.code ? { code: c.code } : {}),
            reused: c.reused,
          });
        }
      }
      const aiMs = performance.now() - aiStarted;
      const durationMs = performance.now() - started;
      const record = aiRun ?? extraction;
      result = record.result;
      await withJob((tx) =>
        insertExtraction(tx, {
          documentId,
          tier: record.provenance.tier,
          result: record.result,
          provenance: record.provenance,
          textModel: model,
          engineVersion: ENGINE_VERSION,
          templateId,
          durationMs,
          timings: {
            read: readMs,
            template: templateMs,
            extract: durationMs - readMs - templateMs - aiMs,
            ...(aiRun ? { ai: aiMs } : {}),
          },
        }),
      );
    }

    // One transaction: the invoice carries the extraction and is in review, or neither changed.
    const extraction = result;
    if (!extraction) throw new JobError('extraction_missing', false);
    await withJob(async (tx) => {
      const invoice = await intakeInvoiceOf(tx, documentId);
      if (!invoice) throw new JobError('invoice_missing', false);
      let state = invoice.status;
      if (state === 'extracting') await setInvoiceExtraction(tx, invoice.id, extraction);
      await setInvoicePrintedNumber(tx, invoice.id, printed);
      for (let event = nextEvent(state); event; event = nextEvent(state)) {
        const next = transition(state, event);
        if (!next.ok) throw new JobError('illegal_transition', false);
        if (!(await setInvoiceStatus(tx, invoice.id, state, next.value))) {
          throw new JobError('status_changed');
        }
        state = next.value;
      }
    });
  };
}
