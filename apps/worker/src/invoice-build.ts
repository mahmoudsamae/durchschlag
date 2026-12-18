import type { ValidationFinding } from '@durchschlag/core';
import type { BuildError, buildEInvoice, EInvoiceServices } from '@durchschlag/einvoice';

// What both invoice jobs (validate, render_artifacts; ADR-0017) share: the builder they call and how a failed build
// becomes stored findings or a retry. The builder is a parameter, so tests run the handlers without the services;
// the real one is `buildEInvoice` (core checks -> XML -> KoSIT -> Gotenberg -> Mustang, ADR-0009).

export type Builder = typeof buildEInvoice;

export interface InvoiceJobDeps {
  readonly build: Builder;
  readonly services: EInvoiceServices;
}

/** Findings are short, and `technical` is only kept for a rule nobody has a plain text for. */
const cut = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 300);

/** An unreachable service is not a verdict: the job retries. */
export function isUnavailable(error: BuildError): boolean {
  return (
    (error.stage === 'kosit' && error.reason === 'unavailable') ||
    (error.stage === 'gotenberg' && error.reason === 'unavailable') ||
    (error.stage === 'mustang' && error.reason === 'unavailable')
  );
}

/** The stored findings of a rejected build. One entry per rule id; a stage without rule ids gets a label. */
export function findingsOf(error: BuildError): ValidationFinding[] {
  switch (error.stage) {
    case 'checks':
      return error.findings.map((f): ValidationFinding => ({
        ruleId: f.ruleId,
        stage: 'checks',
        message: f.message,
        ...('path' in f && f.path ? { target: f.path.slice(0, 60) } : {}),
      }));
    case 'kosit':
    case 'mustang': {
      const found = (error.report?.findings ?? []).filter((f) => f.level === 'error');
      if (found.length === 0) {
        return [
          {
            ruleId: error.reason === 'rejected' ? error.stage.toUpperCase() : 'SCENARIO',
            stage: error.stage,
          },
        ];
      }
      return found.map((f) => ({ ruleId: f.id, stage: error.stage, technical: cut(f.text) }));
    }
    case 'gotenberg':
      return [{ ruleId: 'PDF/A-3', stage: 'gotenberg' }];
    case 'xml':
      return [{ ruleId: 'XML', stage: 'xml' }];
  }
}

/** Findings of several builds, one per rule id. */
export function uniqueFindings(list: readonly ValidationFinding[]): ValidationFinding[] {
  const seen = new Set<string>();
  return list.filter((f) => {
    const key = `${f.stage}:${f.ruleId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
