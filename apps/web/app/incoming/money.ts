import { cents, formatCentsDe, incomingCents } from '@durchschlag/core';

// Amounts of a received invoice: euros the German way; another currency keeps its code and the document's digits.

export function money(value: number | null, currency: string | null): string {
  if (value === null) return '—';
  const text = formatCentsDe(cents(value));
  return currency === null || currency === 'EUR' ? text : text.replace('€', currency);
}

/** A decimal as the document wrote it, with a decimal comma. */
export const decimalDe = (value: string | null): string =>
  value === null ? '—' : value.replace('.', ',');

/** An amount as the document wrote it: two decimals when it can be read exactly, else its own digits. */
export function amount(value: string | null, currency: string | null): string {
  const exact = incomingCents(value);
  return exact === null ? decimalDe(value) : money(exact, currency);
}
