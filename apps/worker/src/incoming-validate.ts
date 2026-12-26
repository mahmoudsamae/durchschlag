import { createHash } from 'node:crypto';

import { INCOMING_MAX_XML_BYTES, type IncomingVerdict } from '@durchschlag/core';
import { getIncoming, type IncomingFinding, insertIncomingValidation } from '@durchschlag/db';
import { type KositClientOptions, validateWithKosit } from '@durchschlag/einvoice';
import { type FileStore, incomingKey } from '@durchschlag/storage';

import { JobError, type JobHandler } from './handlers.js';

// Job `incoming_validate` (ADR-0021): KoSIT judges the XML of a received invoice, as the bytes that arrived. The
// answer is appended with its raw report. An unreachable validator is never a verdict: the job retries, and after
// the last attempt records `unavailable`, which a person can ask to repeat.

export interface Judgement {
  readonly verdict: Exclude<IncomingVerdict, 'pending' | 'unavailable'>;
  readonly scenario: string | null;
  readonly findings: readonly IncomingFinding[];
  /** The raw KoSIT report; null when it was not asked. */
  readonly report: string | null;
}

/** KoSIT's answer in our terms, or null when it could not be reached. */
export async function judgeIncoming(
  xml: Uint8Array,
  profile: string | null,
  kosit: KositClientOptions,
): Promise<Judgement | null> {
  const result = await validateWithKosit(xml, kosit);
  if (!result.ok) return null;
  const report = result.value;
  const findings = report.findings.slice(0, 100).map((f) => ({
    ruleId: f.id.slice(0, 80),
    level: f.level,
    technical: f.text.slice(0, 300),
  }));
  const scenario = report.scenario ?? null;
  if (report.accepted) return { verdict: 'valid', scenario, findings, report: report.raw };
  if (scenario !== null) return { verdict: 'invalid', scenario, findings, report: report.raw };
  // No scenario: KoSIT has no rules for this profile, which says nothing about the invoice. A document that names
  // no profile at all is another matter: EN 16931 requires one (BR-01).
  if (profile === null) {
    return {
      verdict: 'invalid',
      scenario,
      findings: [{ ruleId: 'BR-01', level: 'error', technical: '' }, ...findings],
      report: report.raw,
    };
  }
  return { verdict: 'not_checkable', scenario, findings, report: report.raw };
}

export const INCOMING_VALIDATE_MAX_ATTEMPTS = 5;

export function createIncomingValidateHandler(deps: {
  readonly storage: FileStore;
  readonly kosit: KositClientOptions;
}): JobHandler {
  return async (context) => {
    const incomingId = context.payload['incomingId'];
    if (incomingId === undefined) throw new JobError('no_incoming_id', false);
    const invoice = await context.withJob((tx) => getIncoming(tx, incomingId));
    if (!invoice) return;
    const xml = await deps.storage.read(invoice.xmlStorageKey, INCOMING_MAX_XML_BYTES);
    if (!xml) throw new JobError('file_missing');

    const judged = await judgeIncoming(xml, invoice.profile, deps.kosit);
    if (!judged) {
      if (context.attempt < INCOMING_VALIDATE_MAX_ATTEMPTS) {
        throw new JobError('services_unavailable');
      }
      await context.withJob((tx) =>
        insertIncomingValidation(tx, {
          incomingId,
          verdict: 'unavailable',
          scenario: null,
          findings: [],
          report: null,
        }),
      );
      return;
    }

    let report: { sha256: string; storageKey: string } | null = null;
    if (judged.report !== null) {
      const bytes = Buffer.from(judged.report, 'utf8');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const storageKey = incomingKey(context.tenantId, sha256);
      await deps.storage.write(storageKey, bytes);
      report = { sha256, storageKey };
    }
    await context.withJob((tx) =>
      insertIncomingValidation(tx, {
        incomingId,
        verdict: judged.verdict,
        scenario: judged.scenario,
        findings: judged.findings,
        report,
      }),
    );
  };
}
