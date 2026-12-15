// Target formats. The CustomizationID (BT-24, CII: GuidelineSpecifiedDocumentContextParameter) is set from this
// table and never copied from input: @e-invoice-eu/core passes the input value through unchanged, which in spike 01
// turned an XRechnung request into a plain EN 16931 document that KoSIT validated without the XRechnung rules
// (AGENTS.md rule 8, risk R1). `formats.test.ts` asserts the GuidelineID of every generated format.

export const EINVOICE_FORMATS = ['zugferd', 'xrechnung'] as const;
export type EInvoiceFormat = (typeof EINVOICE_FORMATS)[number];

export interface FormatSpec {
  /** Format id of @e-invoice-eu/core. */
  readonly library: 'CII' | 'XRECHNUNG-CII';
  /** BT-24 specification identifier, written into the XML. */
  readonly customizationId: string;
  /** Scenario name KoSIT must report for this document (proves which rule set ran). */
  readonly kositScenario: string;
  /** true: the XML is embedded into a PDF/A-3 (Factur-X / ZUGFeRD); false: the XML is the invoice. */
  readonly hybridPdf: boolean;
}

export const FORMAT_SPECS: Readonly<Record<EInvoiceFormat, FormatSpec>> = {
  // ZUGFeRD 2.x / Factur-X profile EN 16931 ("COMFORT"): plain EN 16931 CII embedded in a PDF/A-3 (ADR-0009).
  zugferd: {
    library: 'CII',
    customizationId: 'urn:cen.eu:en16931:2017',
    kositScenario: 'EN16931 (CII)',
    hybridPdf: true,
  },
  // XRechnung 3.0 CII: an XML-only invoice, the format German public buyers require.
  xrechnung: {
    library: 'XRECHNUNG-CII',
    customizationId: 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0',
    kositScenario: 'EN16931 XRechnung (CII)',
    hybridPdf: false,
  },
};
