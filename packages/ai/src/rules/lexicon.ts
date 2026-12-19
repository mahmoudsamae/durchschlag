// Label lexicon of Tier 1a (ADR-0014), German and English. Patterns match a NORMALIZED label (rows.ts `normLabel`:
// lower case, ß → ss, no dots, no trailing colon, no currency marks). Whole-label matches only (`^...$`), so a label
// inside a sentence does not count. Adding a synonym here changes the rule version (RULES_VERSION).

export const RULES_VERSION = 'rules-1';

export const SCALAR_LABELS = {
  issueDate:
    /^(rechnungsdatum|rechnungs-datum|datum der rechnung|ausstellungsdatum|invoice date|date of invoice|date of issue|issue date)$/,
  deliveryDate:
    /^(leistungsdatum|lieferdatum|liefertag|leistungstag|tag der lieferung|tag der leistung|delivery date|date of delivery|date of supply|service date|supply date)$/,
  dueDate:
    /^(fällig am|fällig|fälligkeit|fälligkeitsdatum|zahlbar bis|zahlbar bis zum|zahlungsziel|due date|payment due|due|pay by|payable by|payment due date)$/,
  leitwegId: /^(leitweg-id|leitweg id|leitwegid|leitweg-nr)$/,
  buyerReference:
    /^(kundennummer|kunden-nr|kundennr|kd-nr|kdnr|kunden nr|ihre referenz|ihr zeichen|buyer reference|customer no|customer number|customer id|customer reference|your reference)$/,
} as const;

/** A date label that may or may not mean the issue date: value taken with low confidence. */
export const AMBIGUOUS_DATE_LABEL = /^(datum|date)$/;

export const BUYER_BLOCK_LABEL =
  /^(rechnung an|rechnungsempfänger|rechnungsadresse|rechnungsanschrift|kunde|empfänger|bill to|billed to|invoice to|customer|sold to)$/;

/** Only a label that says it is the BUYER's id; the seller's own VAT id is printed on every invoice. */
export const BUYER_VAT_LABEL =
  /^(ihre ust-idnr|ihre ust-id|ust-idnr des kunden|ust-id des kunden|kunden-ust-idnr|ust-idnr kunde|customer vat id|customer vat number|buyer vat id|your vat id|your vat number)$/;

export const TOTAL_LABELS = {
  lineTotal: /^(summe positionen|positionssumme|zwischensumme|subtotal|sub-total|sum of items)$/,
  taxExclusive:
    /^(nettobetrag|summe netto|netto|gesamt netto|nettosumme|rechnungsbetrag netto|total net|net total|net amount|total excl vat|total excluding vat|net)$/,
  taxInclusive:
    /^(gesamtbetrag|bruttobetrag|gesamt brutto|summe brutto|rechnungsbetrag|endbetrag|gesamtsumme|gesamt|rechnungssumme|total|total incl vat|total including vat|gross total|invoice total|total amount|grand total)$/,
  payable:
    /^(zu zahlen|zahlbetrag|offener betrag|amount due|balance due|total due|amount payable)$/,
} as const;

/** A VAT total row: "USt 19 %", "zzgl. 19 % MwSt.", "19 % USt", "VAT 20%", "Umsatzsteuer". */
export const TAX_LABEL =
  /^(zzgl |plus |inkl |incl )?(\d+([,]\d+)? ?% ?)?(ust|mwst|umsatzsteuer|mehrwertsteuer|vat|tax)( \d+([,]\d+)? ?%)?( auf .*| on .*)?$/;

export const ALLOWANCE_LABEL =
  /^(rabatt|nachlass|preisnachlass|abzug|sonderrabatt|treuerabatt|discount|allowance)\b/;
export const CHARGE_LABEL =
  /^(versandkosten|versand|fracht|frachtkosten|verpackung|verpackungskosten|zuschlag|mindermengenzuschlag|anfahrt pauschal|shipping|freight|delivery charge|handling|surcharge|packaging)\b/;

// 381 in German: Rechnungskorrektur or Stornorechnung. NOT "Gutschrift": under § 14 Abs. 2 Satz 5 UStG that is an
// invoice issued by the buyer (self-billing), a different document. It is flagged for the human, never mapped (ADR-0017).
export const CREDIT_NOTE = /\b(rechnungskorrektur|stornorechnung|credit note|credit memo)\b/;
export const SELF_BILLING_TITLE = /\bgutschrift\w*/;
export const INVOICE_TITLE = /^(rechnung|invoice|tax invoice)\b/;

export type Column = 'pos' | 'description' | 'quantity' | 'unit' | 'unitPrice' | 'vat' | 'amount';

export const HEADER_LABELS: ReadonlyArray<readonly [Column, RegExp]> = [
  ['pos', /^(pos|position|nr|#|item no|no|lfd nr)$/],
  [
    'description',
    /^(bezeichnung|beschreibung|artikel|leistung|artikelbezeichnung|leistungsbeschreibung|artikel \/ leistung|description|item|service|product|text)$/,
  ],
  ['quantity', /^(menge|anzahl|anz|stückzahl|qty|quantity|hours|stunden)$/],
  ['unit', /^(einheit|me|eh|unit|uom)$/],
  [
    'unitPrice',
    /^(einzelpreis|ep|preis|e-preis|stückpreis|preis\/einheit|einzelpreis netto|ep netto|unit price|price|rate|price per unit)$/,
  ],
  [
    'vat',
    /^(ust|mwst|ust-satz|mwst-satz|steuersatz|steuer|vat|vat rate|tax|tax rate)( ?%| in %)?$/,
  ],
  [
    'amount',
    /^(betrag|gesamt|gesamtpreis|summe|netto|nettobetrag|gesamt netto|gp|amount|total|line total|net|net amount)$/,
  ],
];

/** Rows inside a line table that are not lines: carry-overs between pages and page numbers. */
export const NOT_A_LINE =
  /^(übertrag|uebertrag|zwischensumme|carried forward|brought forward|seite|page)\b/;

export const COUNTRIES: Readonly<Record<string, string>> = {
  deutschland: 'DE',
  germany: 'DE',
  österreich: 'AT',
  austria: 'AT',
  schweiz: 'CH',
  switzerland: 'CH',
  niederlande: 'NL',
  netherlands: 'NL',
  frankreich: 'FR',
  france: 'FR',
  belgien: 'BE',
  belgium: 'BE',
  'united kingdom': 'GB',
  'vereinigtes königreich': 'GB',
  ireland: 'IE',
  irland: 'IE',
  italien: 'IT',
  italy: 'IT',
  spanien: 'ES',
  spain: 'ES',
  dänemark: 'DK',
  denmark: 'DK',
  polen: 'PL',
  poland: 'PL',
};

/** Words that mark a document as English; everything else is read as German (the target market). */
export const ENGLISH_HINTS =
  /\b(invoice|bill to|quantity|qty|unit price|amount due|subtotal|total|description|due date|vat)\b/;
export const GERMAN_HINTS =
  /\b(rechnung|menge|einzelpreis|betrag|gesamtbetrag|zahlbar|umsatzsteuer|ust|mwst|netto|brutto|bezeichnung|datum)\b/;
