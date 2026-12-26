// "Warum?" notes: one sentence or two of general information per field, with the norm and its official source.
// Not legal or tax advice. Every `verified: true` note was checked against the linked text on gesetze-im-internet.de
// on its `stand` date. The pages show no "Stand" of their own, so `stand` is the date of our check.
// A note whose wording we could not check against the primary source keeps `verified: false` and a [VERIFY]
// marker; the UI never shows it (see `shownNotes`).

export type LegalNoteId =
  | 'invoice-number'
  | 'issue-date'
  | 'delivery-date'
  | 'seller-tax-id'
  | 'buyer-vat-id'
  | 'vat-rate'
  | 'reverse-charge'
  | 'kleinunternehmer'
  | 'correction'
  | 'einvoice-obligation'
  | 'einvoice-format'
  | 'einvoice-transition'
  | 'retention'
  | 'kleinunternehmer-einvoice'
  | 'einvoice-receipt'
  | 'seller-address'
  | 'seller-register'
  | 'seller-contact'
  | 'seller-payment'
  | 'skonto';

export interface LegalNote {
  readonly id: LegalNoteId;
  /** The review field or area the note explains. */
  readonly field: string;
  readonly text: { readonly de: string; readonly en: string };
  /** The norm as cited in German, e.g. "§ 14 Abs. 4 Satz 1 Nr. 4 UStG". */
  readonly norm: string;
  /** Official source of the norm. */
  readonly url: string;
  /** ISO date on which the wording was checked against `url`. */
  readonly stand: string;
  readonly verified: boolean;
  /**
   * `law` (the default): a statute on gesetze-im-internet.de. `format`: a rule of the XRechnung standard, which the
   * receiver's validator enforces; it is not a law, and the UI words it as "the e-invoice format requires".
   */
  readonly kind?: 'law' | 'format';
}

const USTG = 'https://www.gesetze-im-internet.de/ustg_1980';
const USTDV = 'https://www.gesetze-im-internet.de/ustdv_1980';
const STAND = '2026-12-15';

export const LEGAL_NOTES: readonly LegalNote[] = [
  {
    id: 'skonto',
    field: 'skonto',
    text: {
      de: 'Skonto ändert die Beträge der Rechnung nicht. Die Umsatzsteuer wird erst berichtigt, wenn der Kunde tatsächlich mit Abzug zahlt, und zwar für den Zeitraum, in dem das geschieht.',
      en: 'Skonto does not change the amounts of the invoice. VAT is corrected only when the customer actually pays with the discount, for the period in which that happens.',
    },
    norm: '§ 17 Abs. 1 UStG',
    url: `${USTG}/__17.html`,
    stand: '2026-12-25',
    verified: true,
  },
  {
    id: 'invoice-number',
    field: 'number',
    text: {
      de: 'Eine Rechnung braucht eine fortlaufende Nummer mit einer oder mehreren Zahlenreihen, die nur einmal vergeben wird. Durchschlag vergibt sie erst bei der Festschreibung, damit keine Nummer doppelt vorkommt.',
      en: 'An invoice needs a sequential number, with one or more series, that is issued only once. Durchschlag assigns it at finalization so that no number is used twice.',
    },
    norm: '§ 14 Abs. 4 Satz 1 Nr. 4 UStG',
    url: `${USTG}/__14.html`,
    stand: STAND,
    verified: true,
  },
  {
    id: 'issue-date',
    field: 'issueDate',
    text: {
      de: 'Das Ausstellungsdatum gehört zu den Pflichtangaben einer Rechnung.',
      en: 'The date of issue is one of the mandatory details of an invoice.',
    },
    norm: '§ 14 Abs. 4 Satz 1 Nr. 3 UStG',
    url: `${USTG}/__14.html`,
    stand: STAND,
    verified: true,
  },
  {
    id: 'delivery-date',
    field: 'deliveryDate',
    text: {
      de: 'Die Rechnung muss den Zeitpunkt der Lieferung oder sonstigen Leistung nennen.',
      en: 'The invoice must state when the goods were delivered or the service was performed.',
    },
    norm: '§ 14 Abs. 4 Satz 1 Nr. 6 UStG',
    url: `${USTG}/__14.html`,
    stand: STAND,
    verified: true,
  },
  {
    id: 'seller-tax-id',
    field: 'seller',
    text: {
      de: 'Der leistende Unternehmer gibt seine Steuernummer vom Finanzamt oder seine Umsatzsteuer-Identifikationsnummer vom Bundeszentralamt für Steuern an. Durchschlag übernimmt sie aus Ihren Stammdaten.',
      en: 'The supplier states the tax number issued by the tax office or the VAT identification number issued by the Federal Central Tax Office. Durchschlag takes it from your master data.',
    },
    norm: '§ 14 Abs. 4 Satz 1 Nr. 2 UStG',
    url: `${USTG}/__14.html`,
    stand: STAND,
    verified: true,
  },
  {
    id: 'buyer-vat-id',
    field: 'buyer.vatId',
    text: {
      de: 'Bei bestimmten Leistungen in einen anderen EU-Mitgliedstaat müssen die USt-IdNr. des Unternehmers und die des Leistungsempfängers auf der Rechnung stehen. Auch die Steuerkategorie „Reverse Charge“ verlangt nach EN 16931 eine Kennung des Käufers.',
      en: 'For certain services to another EU member state, the invoice must show the VAT identification numbers of both the supplier and the customer. Under EN 16931 the reverse-charge VAT category also requires a buyer identifier.',
    },
    norm: '§ 14a Abs. 1 Satz 3 UStG',
    url: `${USTG}/__14a.html`,
    stand: STAND,
    verified: true,
  },
  {
    id: 'vat-rate',
    field: 'lines.vatRate',
    text: {
      de: 'Die Rechnung nennt den anzuwendenden Steuersatz und den Steuerbetrag, oder bei einer Steuerbefreiung einen Hinweis darauf.',
      en: 'The invoice states the applicable VAT rate and the tax amount, or, for an exempt supply, a note that an exemption applies.',
    },
    norm: '§ 14 Abs. 4 Satz 1 Nr. 8 UStG',
    url: `${USTG}/__14.html`,
    stand: STAND,
    verified: true,
  },
  {
    id: 'reverse-charge',
    field: 'lines.category',
    text: {
      de: 'Schuldet der Leistungsempfänger die Steuer (§ 13b UStG, z. B. bei Bauleistungen), muss die Rechnung die Angabe „Steuerschuldnerschaft des Leistungsempfängers“ enthalten. Ein gesonderter Steuerausweis entfällt.',
      en: 'If the customer owes the VAT (§ 13b UStG, for example for construction services), the invoice must carry the wording "Steuerschuldnerschaft des Leistungsempfängers". No VAT amount is shown separately.',
    },
    norm: '§ 14a Abs. 5 UStG',
    url: `${USTG}/__14a.html`,
    stand: STAND,
    verified: true,
  },
  {
    id: 'kleinunternehmer',
    field: 'exemptionText',
    text: {
      de: 'Eine Kleinunternehmer-Rechnung nennt das Entgelt in einer Summe und einen Hinweis darauf, dass die Steuerbefreiung für Kleinunternehmer nach § 19 UStG gilt.',
      en: 'A small-business invoice states the price as one sum and notes that the small-business exemption under § 19 UStG applies.',
    },
    norm: '§ 34a Satz 1 Nr. 5 UStDV',
    url: `${USTDV}/__34a.html`,
    stand: STAND,
    verified: true,
  },
  {
    id: 'correction',
    field: 'documentType',
    text: {
      de: 'Eine Rechnung kann berichtigt werden, wenn Angaben fehlen oder unzutreffend sind. Das geschieht durch ein Dokument, das sich spezifisch und eindeutig auf die ursprüngliche Rechnung bezieht.',
      en: 'An invoice can be corrected if details are missing or wrong. This is done with a document that refers specifically and unambiguously to the original invoice.',
    },
    norm: '§ 31 Abs. 5 UStDV',
    url: `${USTDV}/__31.html`,
    stand: STAND,
    verified: true,
  },
  {
    id: 'einvoice-obligation',
    field: 'format',
    text: {
      de: 'Für Leistungen an andere Unternehmer ist die Rechnung als elektronische Rechnung nach der europäischen Norm auszustellen, wenn beide Unternehmer im Inland ansässig sind. Verlangt ist die europäische Norm (EN 16931), nicht ausdrücklich die XRechnung.',
      en: 'For supplies to other businesses, the invoice must be issued as an e-invoice following the European standard if both businesses are established in Germany. The European standard (EN 16931) is required, not XRechnung specifically.',
    },
    norm: '§ 14 Abs. 2 Satz 2 Nr. 1 UStG',
    url: `${USTG}/__14.html`,
    stand: STAND,
    verified: true,
  },
  {
    // [VERIFY] The statute names the European standard. That ZUGFeRD in the EN 16931 profile qualifies rests on the BMF
    // letter of 15 Oct 2024 as summarised by chambers of commerce (docs/compliance-de.md, section 1); not read in the
    // primary text. Never shown until it is.
    id: 'einvoice-format',
    field: 'format',
    text: {
      de: '[VERIFY] Eine ZUGFeRD-Rechnung im Profil EN 16931 erfüllt die Pflicht zur E-Rechnung; die XRechnung ist nicht vorgeschrieben.',
      en: '[VERIFY] A ZUGFeRD invoice in the EN 16931 profile meets the e-invoice obligation; XRechnung is not mandatory.',
    },
    norm: 'BMF-Schreiben vom 15.10.2024',
    url: 'https://www.bundesfinanzministerium.de',
    stand: STAND,
    verified: false,
  },
  {
    id: 'einvoice-transition',
    field: 'format',
    text: {
      de: 'Für Umsätze bis Ende 2026 sind noch Papier oder, mit Zustimmung des Empfängers, andere elektronische Formate erlaubt. Für 2027 gilt das nur, wenn der Gesamtumsatz des Vorjahres nicht über 800 000 Euro lag.',
      en: 'For supplies made until the end of 2026, paper or, with the recipient’s consent, other electronic formats are still allowed. For 2027 this applies only if the previous year’s total turnover did not exceed 800,000 euros.',
    },
    norm: '§ 27 Abs. 38 UStG',
    url: `${USTG}/__27.html`,
    stand: STAND,
    verified: true,
  },
  {
    id: 'retention',
    field: 'archive',
    text: {
      de: 'Rechnungen sind acht Jahre aufzubewahren. Die Frist beginnt mit dem Schluss des Kalenderjahres, in dem die Rechnung ausgestellt wurde.',
      en: 'Invoices must be kept for eight years. The period starts at the end of the calendar year in which the invoice was issued.',
    },
    norm: '§ 14b Abs. 1 UStG',
    url: `${USTG}/__14b.html`,
    stand: STAND,
    verified: true,
  },
  {
    id: 'kleinunternehmer-einvoice',
    field: 'format',
    text: {
      de: 'Eine Kleinunternehmer-Rechnung darf abweichend von der E-Rechnungspflicht immer als sonstige Rechnung übermittelt werden, also auf Papier oder in einem anderen elektronischen Format.',
      en: 'A small-business invoice may always be sent as an "other invoice", on paper or in another electronic format, instead of as an e-invoice.',
    },
    norm: '§ 34a Satz 4 UStDV',
    url: `${USTDV}/__34a.html`,
    stand: STAND,
    verified: true,
  },
  {
    // [VERIFY] Secondary sources say every business must be able to RECEIVE e-invoices since 2025. None of the
    // primary texts we checked (§§ 14, 14a, 14b, 19, 27 UStG, §§ 31, 34a UStDV) says so in these words, so this note
    // stays hidden until the source is found.
    id: 'einvoice-receipt',
    field: 'format',
    text: {
      de: '[VERIFY] Alle Unternehmer müssen E-Rechnungen empfangen können.',
      en: '[VERIFY] Every business must be able to receive e-invoices.',
    },
    norm: '[VERIFY]',
    url: `${USTG}/__14.html`,
    stand: STAND,
    verified: false,
  },
  {
    id: 'seller-address',
    field: 'seller.address',
    text: {
      de: 'Eine Rechnung muss den vollständigen Namen und die vollständige Anschrift des leistenden Unternehmers enthalten. Durchschlag übernimmt beides aus Ihren Stammdaten.',
      en: 'An invoice must state the full name and the full address of the supplier. Durchschlag takes both from your master data.',
    },
    norm: '§ 14 Abs. 4 Satz 1 Nr. 1 UStG',
    url: `${USTG}/__14.html`,
    stand: '2026-12-18',
    verified: true,
  },
  {
    id: 'seller-register',
    field: 'seller.legalRegistrationId',
    text: {
      de: 'Auf Geschäftsbriefen eines Kaufmanns müssen Firma, Ort der Handelsniederlassung, Registergericht und Handelsregisternummer stehen. Ohne Eintragung lassen Sie das Feld leer.',
      en: 'Business letters of a merchant must state the company name, the place of business, the register court and the commercial register number. Without an entry, leave the field empty.',
    },
    norm: '§ 37a HGB',
    url: 'https://www.gesetze-im-internet.de/hgb/__37a.html',
    stand: '2026-12-18',
    verified: true,
  },
  {
    id: 'seller-contact',
    field: 'contact',
    text: {
      de: 'Das Format XRechnung verlangt einen Ansprechpartner des Verkäufers mit Name, Telefonnummer und E-Mail-Adresse. Fehlt er, lehnt der Prüfer des Empfängers die Rechnung ab.',
      en: 'The XRechnung format requires a seller contact with name, telephone number and email address. Without it the receiver’s validator rejects the invoice.',
    },
    norm: 'BR-DE-2, BR-DE-5, BR-DE-6, BR-DE-7 (XRechnung)',
    url: 'https://github.com/itplr-kosit/xrechnung-schematron/blob/master/src/validation/schematron/ubl/XRechnung-UBL-validation.sch',
    stand: '2026-12-18',
    verified: true,
    kind: 'format',
  },
  {
    id: 'seller-payment',
    field: 'payment',
    text: {
      de: 'Das Format XRechnung verlangt Zahlungsangaben. Durchschlag setzt die IBAN nur aus Ihren Stammdaten ein, nie aus einem Dokument oder von einem Sprachmodell.',
      en: 'The XRechnung format requires payment instructions. Durchschlag fills in the IBAN from your master data only, never from a document or a language model.',
    },
    norm: 'BR-DE-1 (XRechnung)',
    url: 'https://github.com/itplr-kosit/xrechnung-schematron/blob/master/src/validation/schematron/ubl/XRechnung-UBL-validation.sch',
    stand: '2026-12-18',
    verified: true,
    kind: 'format',
  },
];

/** The notes the UI may show: verified only. */
export const shownNotes = (): readonly LegalNote[] => LEGAL_NOTES.filter((n) => n.verified);

export function legalNote(id: LegalNoteId): LegalNote | undefined {
  return shownNotes().find((n) => n.id === id);
}
