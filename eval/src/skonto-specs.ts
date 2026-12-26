import { type Spec, SPECS } from './specs.js';

// Skonto wording on uploads (ADR-0021): the same fictitious invoices as the extraction eval, with one line of payment
// terms added. `hint` is what the rules must suggest; an empty list means they must stay silent.

export interface SkontoSpec extends Spec {
  readonly terms: string;
  readonly hint: readonly { readonly days: number; readonly percent: string }[];
}

const base = (id: string): Spec => {
  const spec = SPECS.find((s) => s.id === id);
  if (!spec) throw new Error(`unknown fixture ${id}`);
  return spec;
};

const BASES = { docx: 'docx-simple', xlsx: 'xlsx-simple', pdf: 'pdf-simple' } as const;

function skonto(
  name: string,
  format: keyof typeof BASES,
  terms: string,
  hint: SkontoSpec['hint'] = [],
): SkontoSpec {
  const spec = base(BASES[format]);
  return { ...spec, id: `skonto-${name}`, purpose: `Skonto: ${name}`, terms, hint };
}

const two = [{ days: 14, percent: '2' }];

export const SKONTO_SPECS: readonly SkontoSpec[] = [
  skonto('docx', 'docx', '2 % Skonto bei Zahlung innerhalb von 14 Tagen.', two),
  skonto('xlsx', 'xlsx', 'Zahlbar innerhalb 14 Tagen mit 2 % Skonto, 30 Tage netto.', two),
  skonto('pdf', 'pdf', 'Bei Zahlung innerhalb von 14 Tagen gewähren wir 2 % Skonto.', two),
  skonto('two-levels', 'docx', '3 % Skonto innerhalb von 7 Tagen, 2 % innerhalb von 14 Tagen.', [
    { days: 7, percent: '3' },
    { days: 14, percent: '2' },
  ]),
  skonto('none', 'docx', 'Kein Skonto. Zahlbar innerhalb von 14 Tagen.'),
  skonto('no-deduction', 'xlsx', 'Zahlbar innerhalb von 14 Tagen ohne Abzug.'),
  skonto('excluded', 'pdf', 'Ein Skontoabzug ist nicht möglich, auch nicht 2 % in 14 Tagen.'),
  skonto('until-date', 'docx', '2 % Skonto bei Zahlung bis 28.12.2026.'),
];
