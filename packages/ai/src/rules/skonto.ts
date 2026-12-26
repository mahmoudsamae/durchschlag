import { type SkontoLevel, SkontoLevelSchema } from '@durchschlag/core';

import type { Row } from './rows.js';

// Skonto wording on an uploaded document (ADR-0021): "2 % Skonto bei Zahlung innerhalb von 14 Tagen". The result is a
// SUGGESTION beside the review, never a field of the extraction. Silence is cheap and a wrong discount is not, so
// anything unclear gives nothing: a negation, percentages and day counts that do not pair up, levels that contradict
// each other.

const MENTION = /skonto|cash discount|early[- ]payment discount|discount for (?:early )?payment/i;
const NEGATED =
  /\b(?:kein(?:e|en|erlei)?|ohne)\s+(?:\S+\s+){0,2}?skonto|skonto\S*\s+(?:\S+\s+){0,4}?(?:nicht|ausgeschlossen|entfällt)|nicht\s+skontier|skontierfähig|abgezogen|in abzug gebracht|\bno\s+(?:cash\s+|early[- ]payment\s+)?discount/i;
const VAT_AFTER = /^\s*(?:MwSt|USt|Umsatzsteuer|Mehrwertsteuer|VAT)/i;
const VAT_BEFORE = /(?:MwSt|USt|Umsatzsteuer|Mehrwertsteuer|VAT)\.?:?\s*$/i;
const NET_AFTER = /^\s*(?:rein\s+)?(?:netto|net\b|ohne\s+(?:jeden\s+)?Abzug)/i;
const NET_BEFORE = /\b(?:netto|net)\s*(?:in|within|innerhalb(?:\s+von)?)?\s*$/i;
const PERCENT = /(?<![\d.,])(\d{1,2}(?:[.,]\d{1,2})?)\s*(?:%|Prozent\b|percent\b)/gi;
const DAYS = /(?<![\d.,])(\d{1,3})\s*-?\s*(?:Tage[ns]?|Tg\.|days?)(?!\p{L})/giu;

/** "2,50" becomes "2.5". */
const machine = (text: string): string => {
  const value = text.replace(',', '.');
  return value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
};

/** The levels one sentence states, an empty list when it states none, null when it is unclear. */
function levelsOf(sentence: string): SkontoLevel[] | null {
  if (NEGATED.test(sentence)) return null;
  const percents = [...sentence.matchAll(PERCENT)].filter((m) => {
    const before = sentence.slice(0, m.index);
    const after = sentence.slice(m.index + m[0].length);
    return !VAT_AFTER.test(after) && !VAT_BEFORE.test(before);
  });
  const days = [...sentence.matchAll(DAYS)].filter((m) => {
    const before = sentence.slice(0, m.index);
    const after = sentence.slice(m.index + m[0].length);
    return !NET_AFTER.test(after) && !NET_BEFORE.test(before);
  });
  if (percents.length === 0 || days.length === 0) return [];
  if (percents.length !== days.length || percents.length > 2) return null;
  const levels: SkontoLevel[] = [];
  for (const [i, percent] of percents.entries()) {
    const level = SkontoLevelSchema.safeParse({
      days: Number(days[i]?.[1]),
      percent: machine(percent[1] ?? ''),
    });
    if (!level.success) return null;
    levels.push(level.data);
  }
  levels.sort((a, b) => a.days - b.days);
  // A second, longer period must give less.
  const [first, second] = levels;
  if (
    first &&
    second &&
    !(first.days < second.days && Number(first.percent) > Number(second.percent))
  ) {
    return null;
  }
  return levels;
}

const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?])\s+(?=[A-ZÄÖÜ])/);

export function findSkonto(rows: readonly Row[]): SkontoLevel[] {
  const lines = rows.map((row) =>
    row.cells
      .map((c) => c.text.trim())
      .filter((t) => t !== '')
      .join(' '),
  );
  const found = new Map<string, SkontoLevel[]>();
  for (const [i, line] of lines.entries()) {
    if (!MENTION.test(line)) continue;
    // The line itself, then with its continuation when the sentence runs on into the next or from the previous one.
    const next = /[.!?]$/.test(line) ? undefined : lines[i + 1];
    const previous = i > 0 && !/[.!?]$/.test(lines[i - 1] ?? '') ? lines[i - 1] : undefined;
    const windows = [
      line,
      next === undefined ? null : `${line} ${next}`,
      previous === undefined ? null : `${previous} ${line}`,
    ];
    for (const window of windows) {
      if (window === null) continue;
      const results = sentencesOf(window)
        .filter((s) => MENTION.test(s))
        .map(levelsOf);
      // A negation or a muddle anywhere ends it for the whole document.
      if (results.includes(null)) return [];
      const stated = results.filter((r): r is SkontoLevel[] => r !== null && r.length > 0);
      if (stated.length === 0) continue;
      for (const levels of stated) found.set(JSON.stringify(levels), levels);
      break;
    }
  }
  return found.size === 1 ? ([...found.values()][0] ?? []) : [];
}
