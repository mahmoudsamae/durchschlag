import {
  addDays,
  checkIncomingTotals,
  type IncomingDifference,
  type IncomingInvoice,
  type IncomingStatus,
  type IncomingTotalsCheck,
  type IncomingVerdict,
  type IncomingWarning,
  incomingCents,
  skontoAmount,
} from '@durchschlag/core';
import type { IncomingFile, IncomingRecord } from '@durchschlag/db';

import type { XmlLine } from '../review/xray-map';
import { incomingRuleText } from './rule-texts';

// Everything the detail page of a received invoice shows, as plain data: the page fills it from the database, the
// fixture pages from static values.

export interface IncomingFindingView {
  readonly ruleId: string;
  readonly level: string;
  readonly text: string | null;
  readonly technical: string;
}

export interface IncomingSkontoView {
  readonly days: number;
  readonly percent: string;
  /** Null when the invoice date or the amount is unknown. */
  readonly until: string | null;
  readonly cents: number | null;
}

export interface IncomingViewData {
  readonly id: string;
  readonly status: IncomingStatus;
  readonly verdict: IncomingVerdict;
  readonly receivedAtMs: number;
  readonly isPdf: boolean;
  readonly activeContent: boolean;
  readonly profile: string | null;
  readonly invoice: IncomingInvoice;
  readonly totals: IncomingTotalsCheck;
  readonly skonto: readonly IncomingSkontoView[];
  readonly warnings: readonly IncomingWarning[];
  readonly bankConfirmed: boolean;
  readonly repeats: readonly {
    readonly atMs: number;
    readonly differences: readonly IncomingDifference[];
    readonly otherIban: string | null;
  }[];
  readonly findings: readonly IncomingFindingView[];
  readonly hasReport: boolean;
  readonly xml: { readonly lines: readonly XmlLine[]; readonly truncated: boolean };
  readonly timeline: readonly {
    readonly seq: number;
    readonly action: string;
    readonly atMs: number;
    readonly actorKind: 'user' | 'worker' | 'system';
  }[];
}

export function skontoViews(invoice: IncomingInvoice): IncomingSkontoView[] {
  return invoice.skonto.map((s) => {
    const base = incomingCents(s.base ?? invoice.totals.payable);
    return {
      days: s.days,
      percent: s.percent,
      // The period runs from the invoice date ([VERIFY], ADR-0020).
      until:
        invoice.issueDate !== null && invoice.issueDate > '0001-01-01' && invoice.issueDate < '9000'
          ? addDays(invoice.issueDate, s.days)
          : null,
      cents: base === null ? null : skontoAmount(base, s.percent),
    };
  });
}

export function incomingViewData(input: {
  readonly record: IncomingRecord;
  readonly repeats: readonly IncomingFile[];
  readonly validation: {
    readonly findings: readonly { ruleId: string; level: string; technical: string }[];
    readonly reportStorageKey: string | null;
  } | null;
  readonly xml: IncomingViewData['xml'];
  readonly timeline: IncomingViewData['timeline'];
  readonly locale: 'de' | 'en';
}): IncomingViewData {
  const { record, validation, locale } = input;
  return {
    id: record.id,
    status: record.status,
    verdict: record.verdict,
    receivedAtMs: record.receivedAt.getTime(),
    isPdf: record.file.mime === 'application/pdf',
    activeContent: record.file.activeContent,
    profile: record.profile,
    invoice: record.content,
    totals: checkIncomingTotals(record.content),
    skonto: skontoViews(record.content),
    warnings: record.warnings,
    bankConfirmed: record.bankConfirmedAt !== null,
    repeats: input.repeats.map((r) => ({
      atMs: r.createdAt.getTime(),
      differences: r.differences,
      otherIban: r.otherIban,
    })),
    findings: (validation?.findings ?? []).map((f) => ({
      ruleId: f.ruleId,
      level: f.level,
      text: incomingRuleText(f.ruleId)?.[locale] ?? null,
      technical: f.technical,
    })),
    hasReport: (validation?.reportStorageKey ?? null) !== null,
    xml: input.xml,
    timeline: input.timeline,
  };
}
