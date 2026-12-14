import type { Invoice, Totals, VatBreakdown, VatInfo } from './contracts.js';
import { formatVatRate, parseVatRate, type VatRate, ZERO_VAT_RATE } from './decimal.js';
import { type Cents, formatCents, formatCentsDe, subCents, sumCents, addCents } from './money.js';
import { computeTotals, lineNetAmount } from './totals.js';
import {
  isRateAllowed,
  VAT_CATEGORIES,
  VAT_CATEGORY_CODES,
  type VatCategoryCode,
  type VatCategoryInfo,
  vatAmountCents,
} from './vat.js';

// Pre-validation: pure checks that run BEFORE the KoSIT validator, which stays the final judge.
// Every rule id is a business rule of EN 16931 as implemented by the official XRechnung validator configuration
// (EN16931-CII-validation.xsl, release v2026-08-31, see ADR-0007). Rule texts below paraphrase that source.
// Deliberately not implemented: BR-DEC-* (cents are integers, so at most two decimals by construction), the
// XRechnung-specific BR-DE-* rules (they belong to the XML mapping in packages/einvoice).

// Rule matrix of the VAT category rules, one line per rule number, with every id spelled out:
//   -10 exemption reason (S, Z: forbidden; E, AE, IC, G, O: required)
//       BR-S-10 BR-Z-10 BR-E-10 BR-AE-10 BR-IC-10 BR-G-10 BR-O-10
//   -01 VAT breakdown exists for every used category (S: one or more; all others: exactly one)
//       BR-S-01 BR-Z-01 BR-E-01 BR-AE-01 BR-IC-01 BR-G-01 BR-O-01
//   -02 seller (and for AE, IC buyer) identification, invoice lines (BR-O: no VAT ids allowed)
//       BR-S-02 BR-Z-02 BR-E-02 BR-AE-02 BR-IC-02 BR-G-02 BR-O-02
//   -03 the same, document level allowances
//       BR-S-03 BR-Z-03 BR-E-03 BR-AE-03 BR-IC-03 BR-G-03 BR-O-03
//   -04 the same, document level charges
//       BR-S-04 BR-Z-04 BR-E-04 BR-AE-04 BR-IC-04 BR-G-04 BR-O-04
//   -05 VAT rate rule, invoice lines (S: > 0; Z, E, AE, IC, G: = 0; O: no rate)
//       BR-S-05 BR-Z-05 BR-E-05 BR-AE-05 BR-IC-05 BR-G-05 BR-O-05
//   -06 VAT rate rule, document level allowances
//       BR-S-06 BR-Z-06 BR-E-06 BR-AE-06 BR-IC-06 BR-G-06 BR-O-06
//   -07 VAT rate rule, document level charges
//       BR-S-07 BR-Z-07 BR-E-07 BR-AE-07 BR-IC-07 BR-G-07 BR-O-07
//   -08 taxable amount of the breakdown = lines + charges - allowances of that category and rate
//       BR-S-08 BR-Z-08 BR-E-08 BR-AE-08 BR-IC-08 BR-G-08 BR-O-08
//   -09 tax amount of the breakdown (S: taxable x rate; Z, E, AE, IC, G, O: 0)
//       BR-S-09 BR-Z-09 BR-E-09 BR-AE-09 BR-IC-09 BR-G-09 BR-O-09
// Extras: BR-IC-11, BR-IC-12 (delivery data of an intra-community supply); BR-O-11, BR-O-12, BR-O-13, BR-O-14
// (category O must be the only category); XRechnung: BR-DE-1 (payment instructions).

export type Severity = 'error' | 'warning';

const GENERAL_RULES = [
  'BR-CO-09',
  'BR-CO-10',
  'BR-CO-11',
  'BR-CO-12',
  'BR-CO-13',
  'BR-CO-14',
  'BR-CO-15',
  'BR-CO-16',
  'BR-CO-17',
  'BR-CO-18',
  'BR-CO-19',
  'BR-CO-21',
  'BR-CO-22',
  'BR-CO-23',
  'BR-CO-24',
  'BR-CO-26',
] as const;

const CATEGORY_RULE_NUMBERS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10'] as const;
type CategoryRuleId = `${VatCategoryInfo['rulePrefix']}-${(typeof CATEGORY_RULE_NUMBERS)[number]}`;

const EXTRA_RULES = ['BR-IC-11', 'BR-IC-12', 'BR-O-11', 'BR-O-12', 'BR-O-13', 'BR-O-14'] as const;

/**
 * XRechnung CIUS rules (XRechnung-CII-validation.xsl). Only BR-DE-1 needs a runtime check: BR-DE-19 (correct IBAN) and
 * BR-DE-23-a (credit transfer needs an account) are guaranteed by `PaymentInfoSchema`, which requires a valid IBAN.
 * The other BR-DE rules belong to the XML mapping in packages/einvoice.
 */
const XRECHNUNG_RULES = ['BR-DE-1'] as const;

export type RuleId =
  | (typeof GENERAL_RULES)[number]
  | CategoryRuleId
  | (typeof EXTRA_RULES)[number]
  | (typeof XRECHNUNG_RULES)[number];

/** Every rule this module implements. Adding a rule requires a violating example in the tests. */
export const RULE_IDS: readonly RuleId[] = [
  ...GENERAL_RULES,
  ...VAT_CATEGORY_CODES.flatMap((code) =>
    CATEGORY_RULE_NUMBERS.map((n): CategoryRuleId => `${VAT_CATEGORIES[code].rulePrefix}-${n}`),
  ),
  ...EXTRA_RULES,
  ...XRECHNUNG_RULES,
];

export interface Finding {
  readonly ruleId: RuleId;
  readonly severity: Severity;
  /** Where the problem is, e.g. `lines[2].vat.rate` or `totals.taxInclusive`. */
  readonly path: string;
  /** What happened and how to fix it. German first: it is the product language. */
  readonly message: { readonly de: string; readonly en: string };
  /** Machine-readable details, e.g. expected and actual amount as "256.30". */
  readonly context?: Readonly<Record<string, string>>;
}

// ---------- helpers

type Kind = 'line' | 'allowance' | 'charge';

interface Used {
  readonly kind: Kind;
  readonly index: number;
  readonly label: { readonly de: string; readonly en: string };
  readonly path: string;
  readonly vat: VatInfo;
}

function usedEntries(invoice: Invoice): Used[] {
  return [
    ...invoice.lines.map((l, index): Used => ({
      kind: 'line',
      index,
      label: { de: `Position ${l.id}`, en: `Line ${l.id}` },
      path: `lines[${String(index)}].vat`,
      vat: l.vat,
    })),
    ...invoice.allowances.map((a, index): Used => ({
      kind: 'allowance',
      index,
      label: { de: `Nachlass ${String(index + 1)}`, en: `Allowance ${String(index + 1)}` },
      path: `allowances[${String(index)}].vat`,
      vat: a.vat,
    })),
    ...invoice.charges.map((c, index): Used => ({
      kind: 'charge',
      index,
      label: { de: `Zuschlag ${String(index + 1)}`, en: `Charge ${String(index + 1)}` },
      path: `charges[${String(index)}].vat`,
      vat: c.vat,
    })),
  ];
}

const parsedRate = (rate: string | undefined): VatRate | undefined => {
  if (rate === undefined) return undefined;
  const r = parseVatRate(rate);
  return r.ok ? r.value : undefined;
};

const de$ = (c: Cents): string => formatCentsDe(c);
const en$ = (c: Cents): string => `${formatCents(c)} EUR`;

const rateLabel = (b: { category: VatCategoryCode; rate?: string | undefined }): string =>
  b.rate === undefined
    ? b.category
    : `${b.category} ${formatVatRate(parsedRate(b.rate) ?? ZERO_VAT_RATE)} %`;

function make(
  ruleId: RuleId,
  path: string,
  de: string,
  en: string,
  context?: Readonly<Record<string, string>>,
): Finding {
  return {
    ruleId,
    severity: 'error',
    path,
    message: { de, en },
    ...(context === undefined ? {} : { context }),
  };
}

function mismatch(
  ruleId: RuleId,
  path: string,
  what: { de: string; en: string },
  expected: Cents,
  actual: Cents,
  fix: { de: string; en: string },
): Finding {
  return make(
    ruleId,
    path,
    `${what.de} (${de$(actual)}) stimmt nicht mit dem berechneten Wert (${de$(expected)}) überein. ${fix.de}`,
    `${what.en} (${en$(actual)}) does not match the calculated value (${en$(expected)}). ${fix.en}`,
    { expected: formatCents(expected), actual: formatCents(actual) },
  );
}

// Seller and buyer identification demanded or forbidden by a VAT category (BR-X-02, BR-X-03, BR-X-04)
const SELLER_NEED: Record<VatCategoryInfo['seller'], { de: string; en: string }> = {
  'vat-id-or-tax-registration': {
    de: 'der Verkäufer eine USt-IdNr. (BT-31) oder eine Steuernummer (BT-32) angeben muss',
    en: 'the seller must give a VAT identifier (BT-31) or a tax registration identifier (BT-32)',
  },
  'vat-id': {
    de: 'der Verkäufer eine USt-IdNr. (BT-31) angeben muss; eine Steuernummer genügt nicht',
    en: 'the seller must give a VAT identifier (BT-31); a tax registration identifier is not enough',
  },
  'no-vat-id': {
    de: 'der Verkäufer keine USt-IdNr. angeben darf',
    en: 'the seller must not give a VAT identifier',
  },
};
const BUYER_NEED: Record<Exclude<VatCategoryInfo['buyer'], 'none'>, { de: string; en: string }> = {
  'vat-id-or-legal-registration': {
    de: 'der Käufer eine USt-IdNr. (BT-48) oder eine Registernummer (BT-47) angeben muss',
    en: 'the buyer must give a VAT identifier (BT-48) or a legal registration identifier (BT-47)',
  },
  'vat-id': {
    de: 'der Käufer eine USt-IdNr. (BT-48) angeben muss',
    en: 'the buyer must give a VAT identifier (BT-48)',
  },
  'no-vat-id': {
    de: 'der Käufer keine USt-IdNr. angeben darf',
    en: 'the buyer must not give a VAT identifier',
  },
};

const sellerOk = (need: VatCategoryInfo['seller'], inv: Invoice): boolean => {
  const s = inv.seller;
  switch (need) {
    case 'vat-id-or-tax-registration':
      return s.vatId !== undefined || s.taxRegistrationId !== undefined;
    case 'vat-id':
      return s.vatId !== undefined;
    case 'no-vat-id':
      return s.vatId === undefined;
  }
};
const buyerOk = (need: VatCategoryInfo['buyer'], inv: Invoice): boolean => {
  const b = inv.buyer;
  switch (need) {
    case 'none':
      return true;
    case 'vat-id-or-legal-registration':
      return b.vatId !== undefined || b.legalRegistrationId !== undefined;
    case 'vat-id':
      return b.vatId !== undefined;
    case 'no-vat-id':
      return b.vatId === undefined;
  }
};

const RATE_NEED: Record<VatCategoryInfo['rate'], { de: string; en: string }> = {
  positive: { de: 'muss größer als 0 sein', en: 'must be greater than zero' },
  zero: { de: 'muss 0 sein', en: 'must be zero' },
  absent: { de: 'darf nicht angegeben werden', en: 'must not be given' },
};

const SUFFIX_BY_KIND: Record<Kind, { party: '02' | '03' | '04'; rate: '05' | '06' | '07' }> = {
  line: { party: '02', rate: '05' },
  allowance: { party: '03', rate: '06' },
  charge: { party: '04', rate: '07' },
};

const ruleOf = (category: VatCategoryCode, n: (typeof CATEGORY_RULE_NUMBERS)[number]): RuleId =>
  `${VAT_CATEGORIES[category].rulePrefix}-${n}` as RuleId;

// ---------- checks on the invoice document (no totals needed)

/** Structural business rules on the invoice itself. Pure; never throws for a parsed invoice. */
export function checkInvoice(invoice: Invoice): Finding[] {
  const out: Finding[] = [];

  // BR-CO-09: VAT identifiers start with an ISO 3166-1 alpha-2 prefix (Greece may use EL). We check the form (two
  // capital letters), not the register of country codes (ADR-0007).
  for (const [who, party] of [
    ['seller', invoice.seller],
    ['buyer', invoice.buyer],
  ] as const) {
    if (party.vatId !== undefined && !/^[A-Z]{2}/.test(party.vatId)) {
      out.push(
        make(
          'BR-CO-09',
          `${who}.vatId`,
          `Die USt-IdNr. „${party.vatId}“ muss mit einem Länderkürzel (ISO 3166-1 Alpha-2, z. B. DE) beginnen. Ergänzen Sie das Länderkürzel.`,
          `The VAT identifier "${party.vatId}" must start with an ISO 3166-1 alpha-2 country prefix (for example DE). Add the country prefix.`,
        ),
      );
    }
  }

  // BR-CO-19: an invoicing period needs a start date, an end date, or both
  if (
    invoice.period !== undefined &&
    invoice.period.start === undefined &&
    invoice.period.end === undefined
  ) {
    out.push(
      make(
        'BR-CO-19',
        'period',
        'Der Abrechnungszeitraum hat weder Start- noch Enddatum. Geben Sie mindestens eines an oder entfernen Sie den Zeitraum.',
        'The invoicing period has neither a start nor an end date. Give at least one, or remove the period.',
      ),
    );
  }

  // BR-CO-21, BR-CO-22: document level allowance or charge needs a reason or a reason code
  invoice.allowances.forEach((a, i) => {
    if (a.reason === undefined && a.reasonCode === undefined) {
      out.push(
        make(
          'BR-CO-21',
          `allowances[${String(i)}].reason`,
          `Nachlass ${String(i + 1)} hat keinen Grund. Tragen Sie einen Grund (Text oder Code) ein.`,
          `Allowance ${String(i + 1)} has no reason. Enter a reason (text or code).`,
        ),
      );
    }
  });
  invoice.charges.forEach((c, i) => {
    if (c.reason === undefined && c.reasonCode === undefined) {
      out.push(
        make(
          'BR-CO-22',
          `charges[${String(i)}].reason`,
          `Zuschlag ${String(i + 1)} hat keinen Grund. Tragen Sie einen Grund (Text oder Code) ein.`,
          `Charge ${String(i + 1)} has no reason. Enter a reason (text or code).`,
        ),
      );
    }
  });

  // BR-CO-23, BR-CO-24: the same on invoice lines
  invoice.lines.forEach((line, li) => {
    line.allowances.forEach((a, i) => {
      if (a.reason === undefined && a.reasonCode === undefined) {
        out.push(
          make(
            'BR-CO-23',
            `lines[${String(li)}].allowances[${String(i)}].reason`,
            `Position ${line.id}: Ein Nachlass hat keinen Grund. Tragen Sie einen Grund (Text oder Code) ein.`,
            `Line ${line.id}: an allowance has no reason. Enter a reason (text or code).`,
          ),
        );
      }
    });
    line.charges.forEach((c, i) => {
      if (c.reason === undefined && c.reasonCode === undefined) {
        out.push(
          make(
            'BR-CO-24',
            `lines[${String(li)}].charges[${String(i)}].reason`,
            `Position ${line.id}: Ein Zuschlag hat keinen Grund. Tragen Sie einen Grund (Text oder Code) ein.`,
            `Line ${line.id}: a charge has no reason. Enter a reason (text or code).`,
          ),
        );
      }
    });
  });

  // BR-DE-1 (XRechnung): payment instructions (BG-16) are mandatory. They come from tenant master data.
  if (invoice.payment === undefined) {
    out.push(
      make(
        'BR-DE-1',
        'payment',
        'Die Rechnung enthält keine Zahlungsangaben (BG-16). Für eine XRechnung sind sie Pflicht: Hinterlegen Sie Zahlungsart und IBAN in den Stammdaten.',
        'The invoice has no payment instructions (BG-16). They are mandatory for an XRechnung: enter the payment means and IBAN in the master data.',
      ),
    );
  }

  // BR-CO-26: the buyer must be able to identify the seller automatically
  const seller = invoice.seller;
  if (
    seller.identifier === undefined &&
    seller.legalRegistrationId === undefined &&
    seller.vatId === undefined
  ) {
    out.push(
      make(
        'BR-CO-26',
        'seller',
        'Der Verkäufer hat weder eine USt-IdNr. noch eine Registernummer noch eine andere Kennung. Ergänzen Sie mindestens eine in den Stammdaten.',
        'The seller has no VAT identifier, legal registration identifier or other identifier. Add at least one to the master data.',
      ),
    );
  }

  // VAT category rules per line, allowance and charge
  const seen = new Set<string>();
  const once = (f: Finding): void => {
    const key = `${f.ruleId}|${f.path}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(f);
    }
  };
  for (const u of usedEntries(invoice)) {
    const info = VAT_CATEGORIES[u.vat.category];
    const suffix = SUFFIX_BY_KIND[u.kind];

    // BR-X-05, BR-X-06, BR-X-07: rate rule
    if (!isRateAllowed(u.vat.category, parsedRate(u.vat.rate))) {
      once(
        make(
          ruleOf(u.vat.category, suffix.rate),
          `${u.path}.rate`,
          `${u.label.de}: Bei der Steuerkategorie ${info.name.de} (${info.code}) ${RATE_NEED[info.rate].de}. Wählen Sie die passende Kategorie oder korrigieren Sie den Steuersatz.`,
          `${u.label.en}: for VAT category ${info.name.en} (${info.code}) the rate ${RATE_NEED[info.rate].en}. Choose the matching category or correct the rate.`,
        ),
      );
    }

    // BR-X-02, BR-X-03, BR-X-04: seller and buyer identification
    const ruleId = ruleOf(u.vat.category, suffix.party);
    if (!sellerOk(info.seller, invoice)) {
      once(
        make(
          ruleId,
          'seller',
          `${u.label.de} verwendet die Steuerkategorie ${info.name.de} (${info.code}); dafür gilt: ${SELLER_NEED[info.seller].de}. Korrigieren Sie die Stammdaten des Verkäufers.`,
          `${u.label.en} uses VAT category ${info.name.en} (${info.code}); for it ${SELLER_NEED[info.seller].en}. Correct the seller master data.`,
        ),
      );
    }
    if (info.buyer !== 'none' && !buyerOk(info.buyer, invoice)) {
      once(
        make(
          ruleId,
          'buyer',
          `${u.label.de} verwendet die Steuerkategorie ${info.name.de} (${info.code}); dafür gilt: ${BUYER_NEED[info.buyer].de}. Korrigieren Sie die Angaben zum Käufer.`,
          `${u.label.en} uses VAT category ${info.name.en} (${info.code}); for it ${BUYER_NEED[info.buyer].en}. Correct the buyer data.`,
        ),
      );
    }
  }

  // BR-IC-11, BR-IC-12: an intra-community supply needs a delivery date or invoicing period, and the delivery country
  if (usedEntries(invoice).some((u) => u.vat.category === 'K')) {
    const hasPeriod = invoice.period?.start !== undefined || invoice.period?.end !== undefined;
    if (invoice.delivery?.date === undefined && !hasPeriod) {
      out.push(
        make(
          'BR-IC-11',
          'delivery.date',
          'Bei einer innergemeinschaftlichen Lieferung fehlen Lieferdatum und Abrechnungszeitraum. Geben Sie eines von beiden an.',
          'An intra-community supply has neither a delivery date nor an invoicing period. Give one of them.',
        ),
      );
    }
    if (invoice.delivery?.country === undefined) {
      out.push(
        make(
          'BR-IC-12',
          'delivery.country',
          'Bei einer innergemeinschaftlichen Lieferung fehlt das Lieferland. Geben Sie das Land der Lieferadresse an.',
          'An intra-community supply has no deliver-to country. Give the country of the delivery address.',
        ),
      );
    }
  }

  return out;
}

// ---------- checks of (declared) totals against the invoice

/**
 * Checks totals against the invoice and against each other: BR-CO-10 .. BR-CO-18 and the per-category rules
 * BR-X-01, BR-X-08, BR-X-09, BR-X-10, BR-O-11 .. BR-O-14. `declared` may come from anywhere (extraction, a stored
 * record, an XML file); totals from `computeTotals` always pass.
 * BR-CO-17 is exact: tax = round(taxable x rate / 100) to the cent. The official schematron tolerates +-1.00;
 * we are deliberately stricter (ADR-0007).
 */
export function checkTotals(invoice: Invoice, declared: Totals): Finding[] {
  const out: Finding[] = [];
  const sumLines = sumCents(invoice.lines.map(lineNetAmount));
  const sumAllowances = sumCents(invoice.allowances.map((a) => a.amount));
  const sumCharges = sumCents(invoice.charges.map((c) => c.amount));

  const compare = (
    ruleId: RuleId,
    path: string,
    what: { de: string; en: string },
    expected: Cents,
    actual: Cents,
    fix: { de: string; en: string },
  ): void => {
    if (expected !== actual) out.push(mismatch(ruleId, path, what, expected, actual, fix));
  };

  compare(
    'BR-CO-10',
    'totals.lineTotal',
    { de: 'Die Summe der Positionsbeträge (BT-106)', en: 'The sum of line net amounts (BT-106)' },
    sumLines,
    declared.lineTotal,
    { de: 'Summieren Sie die Positionsbeträge neu.', en: 'Add up the line net amounts again.' },
  );
  compare(
    'BR-CO-11',
    'totals.allowanceTotal',
    { de: 'Die Summe der Nachlässe (BT-107)', en: 'The sum of document allowances (BT-107)' },
    sumAllowances,
    declared.allowanceTotal,
    { de: 'Summieren Sie die Nachlässe neu.', en: 'Add up the allowances again.' },
  );
  compare(
    'BR-CO-12',
    'totals.chargeTotal',
    { de: 'Die Summe der Zuschläge (BT-108)', en: 'The sum of document charges (BT-108)' },
    sumCharges,
    declared.chargeTotal,
    { de: 'Summieren Sie die Zuschläge neu.', en: 'Add up the charges again.' },
  );
  compare(
    'BR-CO-13',
    'totals.taxExclusive',
    { de: 'Der Gesamtbetrag ohne USt (BT-109)', en: 'The total amount without VAT (BT-109)' },
    addCents(subCents(sumLines, declared.allowanceTotal), declared.chargeTotal),
    declared.taxExclusive,
    {
      de: 'Er muss Summe der Positionen minus Nachlässe plus Zuschläge sein.',
      en: 'It must be the sum of lines minus allowances plus charges.',
    },
  );
  compare(
    'BR-CO-14',
    'totals.taxTotal',
    { de: 'Der Gesamtbetrag der USt (BT-110)', en: 'The total VAT amount (BT-110)' },
    sumCents(declared.vat.map((b) => b.tax)),
    declared.taxTotal,
    {
      de: 'Er muss die Summe der Steuerbeträge aller Gruppen sein.',
      en: 'It must be the sum of the tax amounts of all VAT groups.',
    },
  );
  compare(
    'BR-CO-15',
    'totals.taxInclusive',
    { de: 'Der Gesamtbetrag mit USt (BT-112)', en: 'The total amount with VAT (BT-112)' },
    addCents(declared.taxExclusive, declared.taxTotal),
    declared.taxInclusive,
    {
      de: 'Er muss Betrag ohne USt plus USt sein.',
      en: 'It must be the amount without VAT plus the VAT amount.',
    },
  );
  compare(
    'BR-CO-16',
    'totals.payable',
    { de: 'Der Zahlbetrag (BT-115)', en: 'The amount due for payment (BT-115)' },
    addCents(subCents(declared.taxInclusive, declared.prepaid), declared.roundingAmount),
    declared.payable,
    {
      de: 'Er muss Betrag mit USt minus bezahlter Betrag plus Rundungsbetrag sein.',
      en: 'It must be the amount with VAT minus the paid amount plus the rounding amount.',
    },
  );

  // BR-CO-17: tax per group = taxable x rate / 100, rounded to the cent
  declared.vat.forEach((b, i) => {
    const rate = parsedRate(b.rate);
    if (rate === undefined) return;
    compare(
      'BR-CO-17',
      `totals.vat[${String(i)}].tax`,
      {
        de: `Der Steuerbetrag der Gruppe ${rateLabel(b)} (BT-117)`,
        en: `The tax amount of VAT group ${rateLabel(b)} (BT-117)`,
      },
      vatAmountCents(b.taxable, rate),
      b.tax,
      {
        de: 'Er muss Bemessungsgrundlage mal Satz geteilt durch 100 sein, auf Cent gerundet.',
        en: 'It must be taxable amount times rate divided by 100, rounded to the cent.',
      },
    );
  });

  // BR-CO-18
  if (declared.vat.length === 0) {
    out.push(
      make(
        'BR-CO-18',
        'totals.vat',
        'Die Rechnung enthält keine Steueraufschlüsselung. Es wird mindestens eine Gruppe benötigt.',
        'The invoice has no VAT breakdown. At least one group is required.',
      ),
    );
  }

  // BR-X-01: every category that is used needs its breakdown group(s)
  const usedCategories = [...new Set(usedEntries(invoice).map((u) => u.vat.category))];
  for (const category of VAT_CATEGORY_CODES.filter((c) => usedCategories.includes(c))) {
    const info = VAT_CATEGORIES[category];
    const found = declared.vat.filter((b) => b.category === category).length;
    const bad = found === 0 || (info.breakdown === 'exactly-one' && found > 1);
    if (bad) {
      out.push(
        make(
          ruleOf(category, '01'),
          'totals.vat',
          `Die Steuerkategorie ${info.name.de} (${category}) wird verwendet, die Steueraufschlüsselung enthält aber ${found === 0 ? 'keine Gruppe' : `${String(found)} Gruppen`} dafür. ${info.breakdown === 'exactly-one' ? 'Es muss genau eine Gruppe geben' : 'Es muss mindestens eine Gruppe geben'}; erzeugen Sie die Aufschlüsselung neu.`,
          `VAT category ${info.name.en} (${category}) is used, but the VAT breakdown has ${found === 0 ? 'no group' : `${String(found)} groups`} for it. ${info.breakdown === 'exactly-one' ? 'Exactly one group is required' : 'At least one group is required'}; rebuild the breakdown.`,
          { found: String(found) },
        ),
      );
    }
  }

  // BR-X-08, BR-X-09, BR-X-10 per declared group
  const computed = computeTotals(invoice).vat;
  const normalizedRate = (b: VatBreakdown): string =>
    b.category === 'O' ? '' : formatVatRate(parsedRate(b.rate) ?? ZERO_VAT_RATE);
  declared.vat.forEach((b, i) => {
    const info = VAT_CATEGORIES[b.category];
    const at = `totals.vat[${String(i)}]`;
    const match = computed.find(
      (c) => c.category === b.category && normalizedRate(c) === normalizedRate(b),
    );

    // BR-X-08: taxable amount = sum of lines + charges - allowances of the group
    if (match?.taxable !== b.taxable) {
      out.push(
        mismatch(
          ruleOf(b.category, '08'),
          `${at}.taxable`,
          {
            de: `Die Bemessungsgrundlage der Gruppe ${rateLabel(b)} (BT-116)`,
            en: `The taxable amount of VAT group ${rateLabel(b)} (BT-116)`,
          },
          match?.taxable ?? (0 as Cents),
          b.taxable,
          {
            de: 'Sie muss Positionen plus Zuschläge minus Nachlässe dieser Kategorie und dieses Satzes sein.',
            en: 'It must be lines plus charges minus allowances of this category and rate.',
          },
        ),
      );
    }

    // BR-X-09: S: tax = taxable x rate; every other category: tax = 0
    const rate = parsedRate(b.rate);
    if (b.category === 'S') {
      const expected = vatAmountCents(b.taxable, rate ?? ZERO_VAT_RATE);
      if (expected !== b.tax) {
        out.push(
          mismatch(
            'BR-S-09',
            `${at}.tax`,
            {
              de: `Der Steuerbetrag der Gruppe ${rateLabel(b)} (BT-117)`,
              en: `The tax amount of VAT group ${rateLabel(b)} (BT-117)`,
            },
            expected,
            b.tax,
            {
              de: 'Er muss Bemessungsgrundlage mal Steuersatz sein.',
              en: 'It must be the taxable amount times the VAT rate.',
            },
          ),
        );
      }
    } else if (b.tax !== 0) {
      out.push(
        mismatch(
          ruleOf(b.category, '09'),
          `${at}.tax`,
          {
            de: `Der Steuerbetrag der Kategorie ${info.name.de} (${b.category})`,
            en: `The tax amount of category ${info.name.en} (${b.category})`,
          },
          0 as Cents,
          b.tax,
          { de: 'Er muss 0 sein.', en: 'It must be zero.' },
        ),
      );
    }

    // BR-X-10: exemption reason
    const hasReason = b.exemptionReason !== undefined || b.exemptionReasonCode !== undefined;
    if (info.exemptionReason === 'required' && !hasReason) {
      out.push(
        make(
          ruleOf(b.category, '10'),
          `${at}.exemptionReason`,
          `Für die Steuerkategorie ${info.name.de} (${b.category}) fehlt der Befreiungsgrund. Tragen Sie Text oder Code des Grundes in der Steueraufschlüsselung ein.`,
          `VAT category ${info.name.en} (${b.category}) needs an exemption reason. Enter the reason text or code in the VAT breakdown.`,
        ),
      );
    }
    if (info.exemptionReason === 'forbidden' && hasReason) {
      out.push(
        make(
          ruleOf(b.category, '10'),
          `${at}.exemptionReason`,
          `Für die Steuerkategorie ${info.name.de} (${b.category}) darf kein Befreiungsgrund angegeben werden. Entfernen Sie den Grund oder wählen Sie eine andere Kategorie.`,
          `VAT category ${info.name.en} (${b.category}) must not have an exemption reason. Remove the reason or choose another category.`,
        ),
      );
    }
  });

  // BR-O-11 .. BR-O-14: "not subject to VAT" must be the only category of the invoice
  if (declared.vat.some((b) => b.category === 'O')) {
    if (declared.vat.some((b) => b.category !== 'O')) {
      out.push(
        make(
          'BR-O-11',
          'totals.vat',
          'Bei der Steuerkategorie „Nicht steuerbar“ (O) darf es keine weiteren Steuergruppen geben. Trennen Sie die Rechnung oder verwenden Sie überall dieselbe Kategorie.',
          'With VAT category "Not subject to VAT" (O) there must be no other VAT groups. Split the invoice or use the same category everywhere.',
        ),
      );
    }
    const line = invoice.lines.findIndex((l) => l.vat.category !== 'O');
    if (line >= 0) {
      out.push(
        make(
          'BR-O-12',
          `lines[${String(line)}].vat.category`,
          `Position ${invoice.lines[line]?.id ?? ''} hat nicht die Kategorie „Nicht steuerbar“ (O), obwohl die Rechnung diese Kategorie enthält. Verwenden Sie überall dieselbe Kategorie.`,
          `Line ${invoice.lines[line]?.id ?? ''} does not have category "Not subject to VAT" (O), although the invoice contains that category. Use the same category everywhere.`,
        ),
      );
    }
    const allowance = invoice.allowances.findIndex((a) => a.vat.category !== 'O');
    if (allowance >= 0) {
      out.push(
        make(
          'BR-O-13',
          `allowances[${String(allowance)}].vat.category`,
          `Nachlass ${String(allowance + 1)} hat nicht die Kategorie „Nicht steuerbar“ (O). Verwenden Sie überall dieselbe Kategorie.`,
          `Allowance ${String(allowance + 1)} does not have category "Not subject to VAT" (O). Use the same category everywhere.`,
        ),
      );
    }
    const charge = invoice.charges.findIndex((c) => c.vat.category !== 'O');
    if (charge >= 0) {
      out.push(
        make(
          'BR-O-14',
          `charges[${String(charge)}].vat.category`,
          `Zuschlag ${String(charge + 1)} hat nicht die Kategorie „Nicht steuerbar“ (O). Verwenden Sie überall dieselbe Kategorie.`,
          `Charge ${String(charge + 1)} does not have category "Not subject to VAT" (O). Use the same category everywhere.`,
        ),
      );
    }
  }

  return out;
}

/** All checks. Without `declared`, the totals are calculated by `computeTotals` (they then only reveal invoice problems). */
export function runChecks(invoice: Invoice, declared?: Totals): Finding[] {
  return [...checkInvoice(invoice), ...checkTotals(invoice, declared ?? computeTotals(invoice))];
}
