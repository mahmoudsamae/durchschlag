import { z } from 'zod';

import { isValidIsoDate } from './contracts.js';
import { divRoundHalfAwayFromZero, parseScaledDecimal } from './decimal.js';
import { type Cents, cents, formatCentsDe } from './money.js';

// Skonto: a discount for paying within a shorter time. It never changes the invoice: lines, VAT and the amount due
// stay as they are, and nothing here feeds computeTotals. The VAT base is corrected only when the customer actually
// pays with the discount (§ 17 Abs. 1 UStG).
//
// Machine-readable form in BT-20: "Spezifikation Standard XRechnung" 3.0.2 of 20.06.2024, BT-20 and rule BR-DE-18:
// one entry per level, `#SKONTO#TAGE=14#PROZENT=2.00#`, upper case, percent with a dot and two decimals, no other
// whitespace, and a line break after every entry. BASISBETRAG is only for a base other than the amount due (BT-115);
// ours always is the amount due, so it is never written. The product rules (DS-SKONTO-*) are ours, not law.

/** Percent with up to 2 decimals, above 0 and below 100, as a machine decimal string ("2", "2.5"). */
export const SkontoPercentSchema = z.string().refine(
  (s) => {
    const parsed = parseScaledDecimal(s, 2, false);
    return parsed.ok && parsed.value > 0n && parsed.value < 10_000n;
  },
  { error: 'invalid Skonto percentage (above 0, below 100, up to 2 decimals)' },
);

export const SkontoLevelSchema = z.strictObject({
  /** Days from the issue date within which the discount applies. */
  days: z.number().int().min(1).max(365),
  percent: SkontoPercentSchema,
});

export const SKONTO_MAX_LEVELS = 2;
export const SkontoSchema = z.array(SkontoLevelSchema).max(SKONTO_MAX_LEVELS);
export type SkontoLevel = z.infer<typeof SkontoLevelSchema>;

/** Percent in hundredths of a percent ("2.25" -> 225). */
function percentUnits(percent: string): bigint {
  const parsed = parseScaledDecimal(percent, 2, false);
  if (!parsed.ok)
    throw new RangeError('invalid Skonto percentage: parse it with SkontoSchema first');
  return parsed.value;
}

/** `days` calendar days after an ISO date. Computed in UTC, so no time zone or summer time can shift a day. */
export function addDays(iso: string, days: number): string {
  if (!isValidIsoDate(iso)) throw new RangeError('invalid date');
  const [year = 0, month = 1, day = 1] = iso.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** The discount on the amount due: integer cents, rounded once, ties away from zero (ADR-0007). */
export const skontoAmount = (payable: Cents, percent: string): Cents =>
  cents(Number(divRoundHalfAwayFromZero(BigInt(payable) * percentUnits(percent), 10_000n)));

/** "2.00", "2.25": exactly two decimals, as BR-DE-18 demands. */
const fixedPercent = (percent: string): string => {
  const digits = percentUnits(percent).toString().padStart(3, '0');
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
};

/** "2", "2,5": the way a person writes it. */
const germanPercent = (percent: string): string =>
  fixedPercent(percent)
    .replace(/\.?0+$/, '')
    .replace('.', ',');

const germanDate = (iso: string): string => iso.split('-').reverse().join('.');

/** One entry of BT-20, without its line break. */
export const skontoLine = (level: SkontoLevel): string =>
  `#SKONTO#TAGE=${String(level.days)}#PROZENT=${fixedPercent(level.percent)}#`;

/** The sentence on the invoice, with the date from the issue date and the amount in cents. */
export function skontoSentence(level: SkontoLevel, issueDate: string, payable: Cents): string {
  const until = germanDate(addDays(issueDate, level.days));
  const nbsp = String.fromCharCode(0xa0);
  return `Bei Zahlung bis zum ${until} gewähren wir ${germanPercent(level.percent)}${nbsp}% Skonto (${formatCentsDe(
    skontoAmount(payable, level.percent),
  )}).`;
}

export type SkontoRuleId =
  'DS-SKONTO-DUE' | 'DS-SKONTO-DAYS' | 'DS-SKONTO-ORDER' | 'DS-SKONTO-PAYABLE' | 'DS-SKONTO-381';

export interface SkontoFinding {
  readonly ruleId: SkontoRuleId;
  /** Form path of the field that fixes it. */
  readonly path: string;
  readonly message: { readonly de: string; readonly en: string };
}

const OURS = { de: 'Regel von Durchschlag, kein Gesetz: ', en: 'Durchschlag rule, not a law: ' };

/** The product rules on Skonto. Empty for an invoice without Skonto. */
export function checkSkonto(input: {
  readonly skonto: readonly SkontoLevel[];
  readonly documentType: string;
  readonly issueDate: string;
  readonly dueDate: string | undefined;
  readonly payable: Cents;
}): SkontoFinding[] {
  const out: SkontoFinding[] = [];
  const { skonto, issueDate, dueDate } = input;
  const add = (ruleId: SkontoRuleId, path: string, de: string, en: string): void => {
    out.push({ ruleId, path, message: { de: OURS.de + de, en: OURS.en + en } });
  };
  if (skonto.length === 0) return out;
  if (input.documentType === '381') {
    add(
      'DS-SKONTO-381',
      'skonto[0].percent',
      'Eine Rechnungskorrektur hat kein Skonto.',
      'A correction carries no Skonto.',
    );
  }
  if (input.payable <= 0) {
    add(
      'DS-SKONTO-PAYABLE',
      'skonto[0].percent',
      'Skonto setzt einen Zahlbetrag über null voraus.',
      'Skonto needs an amount due above zero.',
    );
  }
  if (dueDate === undefined) {
    add(
      'DS-SKONTO-DUE',
      'dueDate',
      'Zu Skonto gehört ein Fälligkeitsdatum für die Zahlung ohne Abzug.',
      'Skonto needs a due date for payment without discount.',
    );
  }
  skonto.forEach((level, i) => {
    if (dueDate !== undefined && addDays(issueDate, level.days) > dueDate) {
      add(
        'DS-SKONTO-DAYS',
        `skonto[${String(i)}].days`,
        'Die Skontofrist darf nicht nach dem Fälligkeitsdatum enden.',
        'The Skonto period must not end after the due date.',
      );
    }
    const first = skonto[0];
    if (
      i > 0 &&
      first &&
      (level.days <= first.days || percentUnits(level.percent) >= percentUnits(first.percent))
    ) {
      add(
        'DS-SKONTO-ORDER',
        `skonto[${String(i)}].days`,
        'Die zweite Skontostufe läuft länger und gewährt weniger als die erste.',
        'The second Skonto level runs longer and grants less than the first.',
      );
    }
  });
  return out;
}
