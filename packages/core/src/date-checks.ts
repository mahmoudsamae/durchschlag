import type { InvoiceDraft } from './draft.js';

// Checks on the dates of an invoice that belong to the moment of finalization (ADR-0017), next to the EN 16931 rules
// of checks.ts. Pure: the caller passes "today" (a German calendar date) and the latest date of the number range.
//
// Sources (secondary summaries; the primary texts are linked in docs/compliance-de.md, section 4):
//   - § 14 Abs. 4 Satz 1 Nr. 3 UStG: the date of issue is a required statement.
//   - § 14 Abs. 4 Satz 1 Nr. 6 UStG: the time of the supply or service is required, and the invoice must say so
//     when it equals the date of issue. Whether the exact sentence below is the wording the law expects is **[VERIFY]**
//     against the BMF letter on invoice contents (UStAE 14.5); the law asks for the statement, not for these words.
//   - "Not in the future" and "not before the last issued date of the range" are RULES OF THIS PRODUCT, not law. The
//     law (§ 14 UStG) asks for an issue date and a unique number, and does not say either. The messages say so.
//     (A gap or a backwards date makes a tax audit ask questions; that is why the product refuses them.)

export const SERVICE_DATE_NOTE = 'Leistungsdatum entspricht Rechnungsdatum';

export const DATE_RULE_IDS = ['DS-DATE-FUTURE', 'DS-DATE-ORDER', 'DS-SERVICE-DATE'] as const;
export type DateRuleId = (typeof DATE_RULE_IDS)[number];

export interface DateFinding {
  readonly ruleId: DateRuleId;
  /** Form path of the field that fixes it. */
  readonly path: 'issueDate' | 'deliveryDate';
  readonly message: { readonly de: string; readonly en: string };
}

const germanDate = (iso: string): string => iso.split('-').reverse().join('.');

/** True when the invoice says when the supply happened: a date, a period, or the sentence that it equals the issue date. */
export function hasServiceDate(draft: Pick<InvoiceDraft, 'delivery' | 'period' | 'note'>): boolean {
  return (
    draft.delivery?.date !== undefined ||
    draft.period?.start !== undefined ||
    draft.period?.end !== undefined ||
    (draft.note ?? '').toLowerCase().includes(SERVICE_DATE_NOTE.toLowerCase())
  );
}

/**
 * @param today the current German calendar date, `YYYY-MM-DD`
 * @param lastIssueDate the latest issue date already finalized in the same number range and year, or null
 */
export function checkFinalizeDates(
  draft: Pick<InvoiceDraft, 'issueDate' | 'delivery' | 'period' | 'note'>,
  today: string,
  lastIssueDate: string | null,
): DateFinding[] {
  const findings: DateFinding[] = [];
  if (draft.issueDate > today) {
    findings.push({
      ruleId: 'DS-DATE-FUTURE',
      path: 'issueDate',
      message: {
        de: `Regel von Durchschlag, kein Gesetz: Das Rechnungsdatum ${germanDate(draft.issueDate)} liegt in der Zukunft. Eine Rechnung wird erst mit heutigem oder früherem Datum festgeschrieben.`,
        en: `Durchschlag rule, not a law: the issue date ${draft.issueDate} lies in the future. An invoice is finalized with today's date or an earlier one.`,
      },
    });
  }
  if (lastIssueDate !== null && draft.issueDate < lastIssueDate) {
    findings.push({
      ruleId: 'DS-DATE-ORDER',
      path: 'issueDate',
      message: {
        de: `Regel von Durchschlag, kein Gesetz: Das Rechnungsdatum ${germanDate(draft.issueDate)} liegt vor dem der letzten festgeschriebenen Rechnung dieses Nummernkreises (${germanDate(lastIssueDate)}). Nummern und Daten dürfen nicht rückwärts laufen: wählen Sie ein Datum ab dem ${germanDate(lastIssueDate)}.`,
        en: `Durchschlag rule, not a law: the issue date ${draft.issueDate} is earlier than that of the last finalized invoice of this number range (${lastIssueDate}). Numbers and dates must not run backwards.`,
      },
    });
  }
  if (!hasServiceDate(draft)) {
    findings.push({
      ruleId: 'DS-SERVICE-DATE',
      path: 'deliveryDate',
      message: {
        de: `Das Leistungsdatum fehlt. Geben Sie das Datum oder den Zeitraum der Leistung an, oder vermerken Sie „${SERVICE_DATE_NOTE}“.`,
        en: `The date of supply is missing. Enter the date or period of the supply, or state that it equals the issue date.`,
      },
    });
  }
  return findings;
}

/** The calendar date in Germany (`YYYY-MM-DD`) at the given time. Issue dates are German dates, whatever the server's zone. */
export function germanToday(nowMs: number = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(nowMs);
}
