import {
  type RuleId,
  RULE_IDS,
  VAT_CATEGORIES,
  VAT_CATEGORY_CODES,
  type VatCategoryCode,
  type VatCategoryInfo,
} from '@durchschlag/core';

// Plain-language text for every rule the core checks implement, without the invoice's values: what KoSIT or Mustang
// report by rule id is shown with this text instead of the validator's own wording. Core writes its messages inside
// each check, with the values of the invoice; these sentences follow that wording (packages/core/src/checks.ts).
// rule-texts.test.ts fails when core adds a rule without a text here (the category rules are generated, so the
// compiler alone cannot see them all); the general ones are checked against RuleId at compile time.

export interface RuleText {
  readonly de: string;
  readonly en: string;
}

type Text = RuleText;

// The need texts of core's category checks (checks.ts: SELLER_NEED, BUYER_NEED, RATE_NEED), in sentence form.
const SELLER: Readonly<Record<VatCategoryInfo['seller'], Text>> = {
  'vat-id-or-tax-registration': {
    de: 'der Verkäufer muss eine USt-IdNr. (BT-31) oder eine Steuernummer (BT-32) angeben',
    en: 'the seller must give a VAT identifier (BT-31) or a tax registration identifier (BT-32)',
  },
  'vat-id': {
    de: 'der Verkäufer muss eine USt-IdNr. (BT-31) angeben; eine Steuernummer genügt nicht',
    en: 'the seller must give a VAT identifier (BT-31); a tax registration identifier is not enough',
  },
  'no-vat-id': {
    de: 'der Verkäufer darf keine USt-IdNr. angeben',
    en: 'the seller must not give a VAT identifier',
  },
};

const BUYER: Readonly<Record<Exclude<VatCategoryInfo['buyer'], 'none'>, Text>> = {
  'vat-id-or-legal-registration': {
    de: 'der Käufer muss eine USt-IdNr. (BT-48) oder eine Registernummer (BT-47) angeben',
    en: 'the buyer must give a VAT identifier (BT-48) or a legal registration identifier (BT-47)',
  },
  'vat-id': {
    de: 'der Käufer muss eine USt-IdNr. (BT-48) angeben',
    en: 'the buyer must give a VAT identifier (BT-48)',
  },
  'no-vat-id': {
    de: 'der Käufer darf keine USt-IdNr. angeben',
    en: 'the buyer must not give a VAT identifier',
  },
};

const RATE: Readonly<Record<VatCategoryInfo['rate'], Text>> = {
  positive: {
    de: 'muss der Steuersatz größer als 0 sein',
    en: 'the rate must be greater than zero',
  },
  zero: { de: 'muss der Steuersatz 0 sein', en: 'the rate must be zero' },
  absent: { de: 'darf kein Steuersatz angegeben werden', en: 'no rate may be given' },
};

/** Where the rule applies: a line, a document-level allowance or a charge. */
const KIND = {
  line: { de: 'einer Position', en: 'an invoice line' },
  allowance: { de: 'einem Nachlass', en: 'a document allowance' },
  charge: { de: 'einem Zuschlag', en: 'a document charge' },
} as const;

/** BR-S-01 … BR-O-10 for one category, worded like core's checks. */
function categoryTexts(code: VatCategoryCode): Record<string, Text> {
  const info = VAT_CATEGORIES[code];
  const de = `${info.name.de} (${code})`;
  const en = `${info.name.en} (${code})`;
  const p = info.rulePrefix;
  const party = (kind: keyof typeof KIND): Text => {
    const buyer = info.buyer === 'none' ? undefined : BUYER[info.buyer];
    return {
      de: `Bei ${KIND[kind].de} mit der Steuerkategorie ${de} gilt: ${SELLER[info.seller].de}${buyer ? `, und ${buyer.de}` : ''}.`,
      en: `For ${KIND[kind].en} with VAT category ${en}, ${SELLER[info.seller].en}${buyer ? `, and ${buyer.en}` : ''}.`,
    };
  };
  const rate = (kind: keyof typeof KIND): Text => ({
    de: `Bei ${KIND[kind].de} mit der Steuerkategorie ${de} ${RATE[info.rate].de}.`,
    en: `For ${KIND[kind].en} with VAT category ${en}, ${RATE[info.rate].en}.`,
  });
  return {
    [`${p}-01`]: {
      de: `Wird die Steuerkategorie ${de} verwendet, braucht die Steueraufschlüsselung ${info.breakdown === 'exactly-one' ? 'genau eine Gruppe' : 'mindestens eine Gruppe'} dafür.`,
      en: `If VAT category ${en} is used, the VAT breakdown needs ${info.breakdown === 'exactly-one' ? 'exactly one group' : 'at least one group'} for it.`,
    },
    [`${p}-02`]: party('line'),
    [`${p}-03`]: party('allowance'),
    [`${p}-04`]: party('charge'),
    [`${p}-05`]: rate('line'),
    [`${p}-06`]: rate('allowance'),
    [`${p}-07`]: rate('charge'),
    [`${p}-08`]: {
      de: `Die Bemessungsgrundlage einer Gruppe der Steuerkategorie ${de} (BT-116) muss Positionen plus Zuschläge minus Nachlässe dieser Kategorie und dieses Satzes sein.`,
      en: `The taxable amount of a group of VAT category ${en} (BT-116) must be lines plus charges minus allowances of that category and rate.`,
    },
    [`${p}-09`]:
      info.rate === 'positive'
        ? {
            de: `Der Steuerbetrag einer Gruppe der Steuerkategorie ${de} (BT-117) muss Bemessungsgrundlage mal Steuersatz sein.`,
            en: `The tax amount of a group of VAT category ${en} (BT-117) must be the taxable amount times the rate.`,
          }
        : {
            de: `Der Steuerbetrag der Steuerkategorie ${de} muss 0 sein.`,
            en: `The tax amount of VAT category ${en} must be zero.`,
          },
    [`${p}-10`]:
      info.exemptionReason === 'required'
        ? {
            de: `Die Steuerkategorie ${de} braucht einen Befreiungsgrund (Text oder Code) in der Steueraufschlüsselung.`,
            en: `VAT category ${en} needs an exemption reason (text or code) in the VAT breakdown.`,
          }
        : {
            de: `Die Steuerkategorie ${de} darf keinen Befreiungsgrund haben.`,
            en: `VAT category ${en} must not have an exemption reason.`,
          },
  };
}

const GENERAL = {
  'BR-CO-09': {
    de: 'Eine USt-IdNr. muss mit einem Länderkürzel beginnen, zum Beispiel DE.',
    en: 'A VAT identifier must start with a country prefix, for example DE.',
  },
  'BR-CO-10': {
    de: 'Die Summe der Positionsbeträge (BT-106) stimmt nicht mit den einzelnen Positionen überein.',
    en: 'The sum of line net amounts (BT-106) does not match the lines.',
  },
  'BR-CO-11': {
    de: 'Die Summe der Nachlässe (BT-107) stimmt nicht mit den einzelnen Nachlässen überein.',
    en: 'The sum of document allowances (BT-107) does not match the allowances.',
  },
  'BR-CO-12': {
    de: 'Die Summe der Zuschläge (BT-108) stimmt nicht mit den einzelnen Zuschlägen überein.',
    en: 'The sum of document charges (BT-108) does not match the charges.',
  },
  'BR-CO-13': {
    de: 'Der Gesamtbetrag ohne USt (BT-109) muss Summe der Positionen minus Nachlässe plus Zuschläge sein.',
    en: 'The total amount without VAT (BT-109) must be the sum of lines minus allowances plus charges.',
  },
  'BR-CO-14': {
    de: 'Der Gesamtbetrag der USt (BT-110) muss die Summe der Steuerbeträge aller Gruppen sein.',
    en: 'The total VAT amount (BT-110) must be the sum of the tax amounts of all groups.',
  },
  'BR-CO-15': {
    de: 'Der Gesamtbetrag mit USt (BT-112) muss Betrag ohne USt plus USt sein.',
    en: 'The total amount with VAT (BT-112) must be the amount without VAT plus VAT.',
  },
  'BR-CO-16': {
    de: 'Der Zahlbetrag (BT-115) muss Betrag mit USt minus bezahlter Betrag plus Rundungsbetrag sein.',
    en: 'The amount due for payment (BT-115) must be the amount with VAT minus the paid amount plus rounding.',
  },
  'BR-CO-17': {
    de: 'Der Steuerbetrag einer Gruppe (BT-117) muss Bemessungsgrundlage mal Satz geteilt durch 100 sein, auf Cent gerundet.',
    en: 'The tax amount of a VAT group (BT-117) must be the taxable amount times the rate divided by 100, rounded to the cent.',
  },
  'BR-CO-18': {
    de: 'Die Rechnung braucht mindestens eine Gruppe in der Steueraufschlüsselung.',
    en: 'The invoice needs at least one group in the VAT breakdown.',
  },
  'BR-CO-19': {
    de: 'Ein Abrechnungszeitraum braucht ein Start- oder ein Enddatum.',
    en: 'An invoicing period needs a start or an end date.',
  },
  'BR-CO-21': {
    de: 'Jeder Nachlass auf Belegebene braucht einen Grund (Text oder Code).',
    en: 'Every document allowance needs a reason (text or code).',
  },
  'BR-CO-22': {
    de: 'Jeder Zuschlag auf Belegebene braucht einen Grund (Text oder Code).',
    en: 'Every document charge needs a reason (text or code).',
  },
  'BR-CO-23': {
    de: 'Jeder Nachlass auf einer Position braucht einen Grund (Text oder Code).',
    en: 'Every line allowance needs a reason (text or code).',
  },
  'BR-CO-24': {
    de: 'Jeder Zuschlag auf einer Position braucht einen Grund (Text oder Code).',
    en: 'Every line charge needs a reason (text or code).',
  },
  'BR-CO-26': {
    de: 'Der Verkäufer braucht eine USt-IdNr., eine Registernummer oder eine andere Kennung.',
    en: 'The seller needs a VAT identifier, a legal registration identifier or another identifier.',
  },
  'BR-IC-11': {
    de: 'Eine innergemeinschaftliche Lieferung braucht ein Lieferdatum oder einen Abrechnungszeitraum.',
    en: 'An intra-community supply needs a delivery date or an invoicing period.',
  },
  'BR-IC-12': {
    de: 'Eine innergemeinschaftliche Lieferung braucht das Lieferland.',
    en: 'An intra-community supply needs the deliver-to country.',
  },
  'BR-O-11': {
    de: 'Bei der Steuerkategorie „Nicht steuerbar“ (O) darf es keine weiteren Steuergruppen geben.',
    en: 'With VAT category "Not subject to VAT" (O) there must be no other VAT groups.',
  },
  'BR-O-12': {
    de: 'Enthält die Rechnung die Kategorie „Nicht steuerbar“ (O), müssen alle Positionen diese Kategorie haben.',
    en: 'If the invoice contains category "Not subject to VAT" (O), every line must have it.',
  },
  'BR-O-13': {
    de: 'Enthält die Rechnung die Kategorie „Nicht steuerbar“ (O), müssen alle Nachlässe diese Kategorie haben.',
    en: 'If the invoice contains category "Not subject to VAT" (O), every allowance must have it.',
  },
  'BR-O-14': {
    de: 'Enthält die Rechnung die Kategorie „Nicht steuerbar“ (O), müssen alle Zuschläge diese Kategorie haben.',
    en: 'If the invoice contains category "Not subject to VAT" (O), every charge must have it.',
  },
  'BR-DE-1': {
    de: 'Eine XRechnung braucht Zahlungsangaben (BG-16): Zahlungsart und IBAN aus den Stammdaten.',
    en: 'An XRechnung needs payment instructions (BG-16): payment means and IBAN from the master data.',
  },
} as const satisfies Partial<Record<RuleId, Text>>;

export const RULE_TEXTS: Readonly<Record<string, Text>> = Object.assign(
  {},
  GENERAL,
  ...VAT_CATEGORY_CODES.map(categoryTexts),
) as Record<string, Text>;

const KNOWN: ReadonlySet<string> = new Set<string>(RULE_IDS);

/** Core's plain text for a rule id a validator reported, or undefined if core does not know the rule. */
export const ruleText = (ruleId: string): RuleText | undefined =>
  KNOWN.has(ruleId) ? RULE_TEXTS[ruleId] : undefined;

/** The field that fixes a known rule, when there is exactly one (form path). */
export const RULE_TARGETS: Readonly<Partial<Record<RuleId, string>>> = {
  'BR-CO-09': 'buyer.vatId',
  'BR-CO-10': 'printed.lineTotal',
  'BR-CO-13': 'printed.taxExclusive',
  'BR-CO-14': 'printed.taxTotal',
  'BR-CO-15': 'printed.taxInclusive',
  'BR-CO-16': 'printed.payable',
  'BR-CO-26': 'seller',
};
