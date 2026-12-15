import { type Cents, formatCentsDe, parseCents } from '@durchschlag/core';

// German amount text <-> integer cents. Parsing and formatting both go through packages/core (ADR-0007),
// so the UI never does money math on floats. `\s` also matches the non-breaking space (U+00A0) that
// formatCentsDe puts before the euro sign.

const EURO_SUFFIX = /\s*€$/u;
const GROUPED = /^-?\d{1,3}(\.\d{3})+(,\d*)?$/;
const PLAIN = /^-?\d+(,\d*)?$/;

/** "1.234,56", "1234,5", "-0,05", "12" -> cents; anything else -> null. Dots are thousands separators. */
export function parseAmountDe(text: string): Cents | null {
  const t = text.replace(/\s/g, '').replace(/€$/u, '');
  if (t === '') return null;
  if (!GROUPED.test(t) && !PLAIN.test(t)) return null;
  const machine = t.replaceAll('.', '').replace(',', '.').replace(/\.$/, '');
  const r = parseCents(machine);
  return r.ok ? r.value : null;
}

/** Cents -> "1.234,56" (no currency sign; the input shows it beside the number). */
export function formatAmountDe(value: Cents): string {
  return formatCentsDe(value).replace(EURO_SUFFIX, '');
}
