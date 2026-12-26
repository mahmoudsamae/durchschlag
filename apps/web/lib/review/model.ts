import {
  buildInvoice,
  type Cents,
  checkSkonto,
  checkTotals,
  computeTotals,
  type DocumentTypeCode,
  type Invoice,
  InvoiceDraftSchema,
  parseCents,
  parseVatRate,
  type RuleId,
  runChecks,
  SERVICE_DATE_NOTE,
  type Severity,
  type SkontoLevel,
  type SkontoRuleId,
  type Totals,
  type VatCategoryCode,
} from '@durchschlag/core';

import type { Regime, ReviewSubject } from './demo';

// The review form: what the reviewer edits, as text, plus the pure step from the form to a checked invoice.
// AI extracts, code decides (ADR-0001): the extraction only fills the form. The VAT category comes from a code rule,
// totals from computeTotals, findings from the core checks. Nothing here changes an amount on its own.

export interface LineForm {
  readonly name: string;
  /** German decimal text, e.g. "32,5". */
  readonly quantity: string;
  readonly unitCode: string;
  /** German decimal text, e.g. "48,00". */
  readonly unitPrice: string;
  /** Percent as German text, e.g. "7" or "5,5". */
  readonly vatRate: string;
  readonly category: VatCategoryCode;
}

export interface AdjustmentForm {
  readonly reason: string;
  readonly amount: Cents | null;
  readonly vatRate: string;
  readonly category: VatCategoryCode;
}

export const PRINTED_KEYS = [
  'lineTotal',
  'taxExclusive',
  'taxTotal',
  'taxInclusive',
  'payable',
] as const;
export type PrintedKey = (typeof PRINTED_KEYS)[number];

export interface SkontoForm {
  readonly days: string;
  /** Percent as German text, e.g. "2" or "2,5". */
  readonly percent: string;
}

/** The stored levels as the two levels of the form. */
export const skontoForm = (levels: readonly SkontoLevel[] = []): SkontoForm[] =>
  [0, 1].map((i) => {
    const level = levels[i];
    return level
      ? { days: String(level.days), percent: level.percent.replace('.', ',') }
      : { days: '', percent: '' };
  });

export interface ReviewForm {
  /** The customer of the register this invoice is for (ADR-0020), or ''. */
  readonly customerId: string;
  readonly documentType: DocumentTypeCode;
  readonly issueDate: string;
  readonly dueDate: string;
  readonly deliveryDate: string;
  readonly buyerReference: string;
  readonly buyer: {
    readonly name: string;
    readonly street: string;
    readonly postalCode: string;
    readonly city: string;
    readonly country: string;
    readonly vatId: string;
    readonly email: string;
  };
  readonly lines: readonly LineForm[];
  readonly allowances: readonly AdjustmentForm[];
  readonly charges: readonly AdjustmentForm[];
  /** Text of the VAT exemption (§ 19 or § 13b wording); only used when the regime has one. */
  readonly exemptionText: string;
  /**
   * "Leistungsdatum entspricht Rechnungsdatum": the service date IS the issue date and the invoice says so in its note.
   * While it is on, the date field is not used (and keeps its value, so unchecking restores it).
   */
  readonly serviceSameAsIssue: boolean;
  /** XRechnung in addition to the ZUGFeRD PDF; core's `xrechnungOffer` decides whether it is offered or required. */
  readonly xrechnung: boolean;
  /** Payment terms of this invoice; empty: the company default (ADR-0020). */
  readonly paymentTerms: string;
  /** The two Skonto levels as typed; an empty level is no level. */
  readonly skonto: readonly SkontoForm[];
  /** Totals as printed on the original. The reviewer confirms them; we never overwrite them. */
  readonly printed: Readonly<Record<PrintedKey, Cents | null>>;
}

/** DOM id of the control for a form path: "lines[0].quantity" -> "f-lines-0-quantity". */
export const fieldId = (path: string): string =>
  `f-${path.replace(/\[(\d+)\]/g, '-$1').replaceAll('.', '-')}`;

/** The VAT category, decided by code from the regime and the printed rate. */
export function categoryFor(regime: Regime, rate: string | undefined): VatCategoryCode {
  switch (regime) {
    case 'reverse-charge':
      return 'AE';
    case 'kleinunternehmer':
      return 'E';
    case 'standard': {
      const parsed = rate === undefined ? undefined : parseVatRate(rate);
      return parsed?.ok === true && parsed.value > 0 ? 'S' : 'Z';
    }
  }
}

/** "1234.5" -> "1234,5": machine decimals to the German text shown in an input. */
const toGerman = (machine: string | undefined): string => (machine ?? '').replace('.', ',');

/** German decimal text -> machine string, or undefined. Dots are thousands separators. */
export function parseGermanDecimal(text: string): string | undefined {
  const t = text.replace(/[\s\u00a0]/g, '');
  if (!/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(t) && !/^-?\d+(,\d+)?$/.test(t)) return undefined;
  return t.replaceAll('.', '').replace(',', '.');
}

const centsOf = (decimal: string | null | undefined): Cents | null => {
  if (decimal === undefined || decimal === null) return null;
  const r = parseCents(decimal);
  return r.ok ? r.value : null;
};

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SERVICE_NOTE = new RegExp(`\\s*${escapeRegExp(SERVICE_DATE_NOTE)}\\.?`, 'i');

/** The note without the service date sentence (the form adds it back from its checkbox). */
export const stripServiceNote = (note: string | undefined): string | undefined => {
  const rest = note?.replace(SERVICE_NOTE, '').trim();
  return rest === undefined || rest === '' ? undefined : rest;
};

/** Fills the form from the extraction. Confidence stays outside the form (see `confidences`). */
export function formFromDemo(demo: ReviewSubject): ReviewForm {
  const x = demo.extraction;
  // A saved draft that says "Leistungsdatum entspricht Rechnungsdatum" and has the same day for both: the checkbox.
  const sameDay =
    SERVICE_NOTE.test(demo.carry?.note ?? x.note?.value ?? '') &&
    x.deliveryDate?.value !== undefined &&
    x.deliveryDate.value === x.issueDate?.value;
  const b = x.buyer;
  const adjustment = (a: (typeof x.allowances)[number]): AdjustmentForm => ({
    reason: a.reason?.value ?? '',
    amount: centsOf(a.amount?.value),
    vatRate: toGerman(a.vatRate?.value),
    category: categoryFor(demo.regime, a.vatRate?.value),
  });
  return {
    customerId: demo.tenant?.customerId ?? '',
    documentType: x.documentType?.value ?? '380',
    issueDate: x.issueDate?.value ?? '',
    dueDate: x.dueDate?.value ?? '',
    deliveryDate: sameDay ? '' : (x.deliveryDate?.value ?? ''),
    buyerReference: x.buyerReference?.value ?? '',
    buyer: {
      name: b?.name?.value ?? '',
      street: b?.street?.value ?? '',
      postalCode: b?.postalCode?.value ?? '',
      city: b?.city?.value ?? '',
      country: b?.country?.value ?? 'DE',
      vatId: b?.vatId?.value ?? '',
      email: b?.email?.value ?? '',
    },
    lines: x.lines.map((l) => ({
      name: l.name?.value ?? '',
      quantity: toGerman(l.quantity?.value),
      unitCode: l.unitCode?.value ?? 'H87',
      unitPrice: toGerman(l.unitPrice?.value),
      vatRate: toGerman(l.vatRate?.value),
      category: categoryFor(demo.regime, l.vatRate?.value),
    })),
    allowances: x.allowances.map(adjustment),
    charges: x.charges.map(adjustment),
    exemptionText: demo.exemptions[0]?.text ?? '',
    serviceSameAsIssue: sameDay,
    xrechnung: demo.tenant?.withXrechnung ?? false,
    paymentTerms: demo.carry?.paymentTerms ?? '',
    skonto: skontoForm(demo.carry?.skonto),
    printed: {
      lineTotal: centsOf(demo.printed.lineTotal),
      taxExclusive: centsOf(demo.printed.taxExclusive),
      taxTotal: centsOf(demo.printed.taxTotal),
      taxInclusive: centsOf(demo.printed.taxInclusive),
      payable: centsOf(demo.printed.payable),
    },
  };
}

/** Confidence per form path, e.g. { "lines[1].quantity": 0.62 }. Paths match the form's. */
export function confidences(demo: ReviewSubject): Record<string, number> {
  const out: Record<string, number> = {};
  const walk = (value: unknown, path: string): void => {
    if (Array.isArray(value)) {
      value.forEach((v, i) => {
        walk(v, `${path}[${String(i)}]`);
      });
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    const rec = value as Record<string, unknown>;
    if (typeof rec['confidence'] === 'number' && 'value' in rec) {
      out[path] = rec['confidence'];
      return;
    }
    for (const [k, v] of Object.entries(rec)) walk(v, path === '' ? k : `${path}.${k}`);
  };
  walk(demo.extraction, '');
  return out;
}

/** Below this, a field is marked "KI-gestützt erkannt · bitte prüfen". */
export const LOW_CONFIDENCE = 0.8;

export type InputProblem = 'required' | 'number' | 'rate' | 'amount' | 'date' | 'invalid';

export interface FieldProblem {
  readonly path: string;
  readonly problem: InputProblem;
}

export interface ReviewFinding {
  readonly ruleId: RuleId | SkontoRuleId;
  /** Errors block "Prüfen"; warnings are shown but left to KoSIT to judge. */
  readonly severity: Severity;
  readonly message: { readonly de: string; readonly en: string };
  /** Form path of the field to jump to, or "seller" for the master data row; undefined if no field fits. */
  readonly target: string | undefined;
}

export interface Mismatch {
  readonly key: PrintedKey;
  readonly printed: Cents;
  readonly computed: Cents;
}

export interface Evaluation {
  readonly invoice: Invoice | undefined;
  readonly totals: Totals | undefined;
  readonly problems: readonly FieldProblem[];
  readonly findings: readonly ReviewFinding[];
  readonly mismatches: readonly Mismatch[];
}

/** The form of an ISO date; whether the day exists is the draft schema's call. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const ADDRESS_KEYS = new Set(['street', 'postalCode', 'city', 'country']);

/** Zod issue path of the draft -> form path. */
function formPathOfDraft(path: readonly PropertyKey[]): string {
  const [head, i, key, sub] = path;
  if (head === 'buyer') {
    if (i === 'address' && typeof key === 'string' && ADDRESS_KEYS.has(key)) return `buyer.${key}`;
    return typeof i === 'string' ? `buyer.${i}` : 'buyer.name';
  }
  if ((head === 'lines' || head === 'allowances' || head === 'charges') && typeof i === 'number') {
    const base = `${head}[${String(i)}]`;
    if (key === 'vat') return `${base}.${sub === 'category' ? 'category' : 'vatRate'}`;
    return typeof key === 'string'
      ? `${base}.${key}`
      : `${base}.${head === 'lines' ? 'name' : 'reason'}`;
  }
  if (head === 'delivery') return 'deliveryDate';
  if (head === 'skonto') {
    return `skonto[${String(typeof i === 'number' ? i : 0)}].${key === 'percent' ? 'percent' : 'days'}`;
  }
  if (head === 'exemptions') return 'exemptionText';
  return typeof head === 'string' ? head : 'issueDate';
}

/** Finding path of the core checks -> form path of the field that fixes it. */
export function targetOfFinding(path: string): string | undefined {
  if (path === 'buyer' || path === 'buyer.vatId') return 'buyer.vatId';
  if (path.startsWith('seller') || path === 'payment') return 'seller';
  const adj = /^(lines|allowances|charges)\[(\d+)\](?:\.(.+))?$/.exec(path);
  if (adj) {
    const [, list = '', index = '', rest = ''] = adj;
    const base = `${list}[${index}]`;
    if (rest === 'vat.rate') return `${base}.vatRate`;
    if (rest.startsWith('vat')) return `${base}.category`;
    if (list !== 'lines' && rest === 'reason') return `${base}.reason`;
    return list === 'lines' ? `${base}.name` : `${base}.reason`;
  }
  const printed = /^totals\.(lineTotal|taxExclusive|taxTotal|taxInclusive|payable)$/.exec(path);
  if (printed) return `printed.${printed[1] ?? ''}`;
  if (/^totals\.vat\[\d+\]\.exemptionReason$/.test(path)) return 'exemptionText';
  if (path.startsWith('totals.vat')) return 'lines[0].category';
  if (path === 'delivery.date' || path === 'period') return 'deliveryDate';
  if (path === 'dueDate' || path.startsWith('skonto[')) return path;
  return undefined;
}

/**
 * A printed total the original does not print: the extraction read the document (ADR-0014) and found no such value.
 * Then the field is optional and shows "Nicht auf dem Original". It is never filled from our own totals: that
 * column compares the original with our calculation, and filling it from ourselves would make the check pass
 * against itself. Demos print every total; a document nothing could be read from (tier `manual`) stays required,
 * because there we cannot know what is printed.
 */
export function notOnOriginal(demo: ReviewSubject, key: PrintedKey): boolean {
  return (
    demo.provenance !== undefined && demo.provenance.tier !== 'manual' && demo.printed[key] === null
  );
}

/** BR-CO rules that check the printed totals against each other (not against our calculation). */
const PRINTED_ARITHMETIC: ReadonlySet<RuleId> = new Set<RuleId>(['BR-CO-15', 'BR-CO-16']);

/**
 * Form -> invoice -> findings. Pure and deterministic; the screen runs it debounced on every change.
 *  - problems: input that cannot be read at all (empty required field, "3,x" as a quantity)
 *  - findings: the core checks on the invoice with OUR totals, plus BR-CO-15/16 on the PRINTED totals
 *  - mismatches: printed total differs from ours. Shown calmly with both values, never "fixed" by code.
 */
export function evaluate(form: ReviewForm, demo: ReviewSubject): Evaluation {
  const problems: FieldProblem[] = [];
  const need = (path: string, value: string): string | undefined => {
    if (value.trim() === '') problems.push({ path, problem: 'required' });
    return value.trim() === '' ? undefined : value.trim();
  };
  /** Date fields hold ISO when the DateInput could read them, otherwise the text as typed. */
  const date = (path: string, value: string, required: boolean): string | undefined => {
    const v = value.trim();
    if (v === '') {
      if (required) problems.push({ path, problem: 'required' });
      return undefined;
    }
    if (!ISO_DATE.test(v)) {
      problems.push({ path, problem: 'date' });
      return undefined;
    }
    return v;
  };
  const optional = (value: string): string | undefined =>
    value.trim() === '' ? undefined : value.trim();
  const decimal = (path: string, text: string, problem: InputProblem): string | undefined => {
    if (text.trim() === '') {
      problems.push({ path, problem: 'required' });
      return undefined;
    }
    const machine = parseGermanDecimal(text);
    if (machine === undefined) problems.push({ path, problem });
    return machine;
  };
  const adjustment = (kind: 'allowances' | 'charges') =>
    form[kind].map((a, i) => {
      const at = `${kind}[${String(i)}]`;
      if (a.amount === null) problems.push({ path: `${at}.amount`, problem: 'amount' });
      return {
        amount: a.amount ?? 0,
        reason: optional(a.reason),
        vat: { category: a.category, rate: decimal(`${at}.vatRate`, a.vatRate, 'rate') },
      };
    });

  // A level counts when either of its fields is filled; then both are needed. The second needs the first.
  const skonto = form.skonto.flatMap((level, i) => {
    const days = level.days.trim();
    const percent = level.percent.trim();
    if (days === '' && percent === '') return [];
    const at = `skonto[${String(i)}]`;
    if (i > 0 && form.skonto[0]?.days.trim() === '' && form.skonto[0].percent.trim() === '') {
      problems.push({ path: 'skonto[0].days', problem: 'required' });
    }
    if (days === '') problems.push({ path: `${at}.days`, problem: 'required' });
    else if (!/^\d{1,3}$/.test(days)) problems.push({ path: `${at}.days`, problem: 'number' });
    return [{ days: Number(days), percent: decimal(`${at}.percent`, percent, 'number') }];
  });

  const exemption = demo.exemptions[0];
  const issueDate = date('issueDate', form.issueDate, true);
  const note = ((base) =>
    form.serviceSameAsIssue ? [base, `${SERVICE_DATE_NOTE}.`].filter(Boolean).join(' ') : base)(
    stripServiceNote(demo.carry?.note ?? demo.extraction.note?.value),
  );
  const candidate = {
    documentType: form.documentType,
    issueDate,
    dueDate: date('dueDate', form.dueDate, false),
    buyerReference: optional(form.buyerReference),
    buyer: {
      name: need('buyer.name', form.buyer.name),
      address: {
        street: need('buyer.street', form.buyer.street),
        postalCode: need('buyer.postalCode', form.buyer.postalCode),
        city: need('buyer.city', form.buyer.city),
        country: need('buyer.country', form.buyer.country),
      },
      vatId: optional(form.buyer.vatId),
      email: optional(form.buyer.email),
    },
    lines: form.lines.map((l, i) => {
      const at = `lines[${String(i)}]`;
      return {
        id: String(i + 1),
        name: need(`${at}.name`, l.name),
        quantity: decimal(`${at}.quantity`, l.quantity, 'number'),
        unitCode: need(`${at}.unitCode`, l.unitCode),
        unitPrice: decimal(`${at}.unitPrice`, l.unitPrice, 'number'),
        vat: { category: l.category, rate: decimal(`${at}.vatRate`, l.vatRate, 'rate') },
      };
    }),
    allowances: adjustment('allowances'),
    charges: adjustment('charges'),
    exemptions:
      exemption === undefined
        ? []
        : [
            {
              category: exemption.category,
              ...(exemption.code === undefined ? {} : { code: exemption.code }),
              ...(optional(form.exemptionText) === undefined
                ? {}
                : { text: optional(form.exemptionText) }),
            },
          ],
    delivery: ((d) => (d === undefined ? undefined : { date: d }))(
      form.serviceSameAsIssue ? issueDate : date('deliveryDate', form.deliveryDate, false),
    ),
    note,
    paymentTerms: optional(form.paymentTerms),
    ...(skonto.length === 0 ? {} : { skonto }),
    ...(demo.carry?.precedingInvoice === undefined
      ? {}
      : { precedingInvoice: demo.carry.precedingInvoice }),
    ...(demo.carry?.period === undefined ? {} : { period: demo.carry.period }),
  };

  const parsed = InvoiceDraftSchema.safeParse(JSON.parse(JSON.stringify(candidate)));
  if (!parsed.success) {
    const seen = new Set(problems.map((p) => p.path));
    for (const issue of parsed.error.issues) {
      const path = formPathOfDraft(issue.path);
      if (!seen.has(path)) {
        seen.add(path);
        problems.push({ path, problem: 'invalid' });
      }
    }
  }
  if (problems.length > 0 || !parsed.success) {
    return { invoice: undefined, totals: undefined, problems, findings: [], mismatches: [] };
  }

  const invoice = buildInvoice(parsed.data, demo.master);
  const totals = computeTotals(invoice);
  const p = form.printed;
  const findings = runChecks(invoice, totals);
  if (
    p.taxExclusive !== null &&
    p.taxTotal !== null &&
    p.taxInclusive !== null &&
    p.payable !== null
  ) {
    const declared: Totals = {
      ...totals,
      taxExclusive: p.taxExclusive,
      taxTotal: p.taxTotal,
      taxInclusive: p.taxInclusive,
      payable: p.payable,
    };
    findings.push(
      ...checkTotals(invoice, declared).filter((f) => PRINTED_ARITHMETIC.has(f.ruleId)),
    );
  }
  // Our rules on Skonto (ADR-0020); packages/einvoice checks them again before any file is made.
  const skontoFindings = checkSkonto({
    skonto: invoice.skonto ?? [],
    documentType: invoice.documentType,
    issueDate: invoice.issueDate,
    dueDate: invoice.dueDate,
    payable: totals.payable,
  });
  for (const key of PRINTED_KEYS) {
    if (p[key] === null && !notOnOriginal(demo, key)) {
      problems.push({ path: `printed.${key}`, problem: 'amount' });
    }
  }

  const mismatches = PRINTED_KEYS.flatMap((key): Mismatch[] => {
    const printed = p[key];
    return printed !== null && printed !== totals[key]
      ? [{ key, printed, computed: totals[key] }]
      : [];
  });

  return {
    invoice,
    totals,
    problems,
    findings: [
      ...findings,
      ...skontoFindings.map((f) => ({ ...f, severity: 'error' as const })),
    ].map((f) => ({
      ruleId: f.ruleId,
      severity: f.severity,
      message: f.message,
      target: targetOfFinding(f.path),
    })),
    mismatches,
  };
}
