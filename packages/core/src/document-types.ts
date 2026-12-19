// Invoice type code (BT-3), UNTDID 1001 subset. Other codes (corrected invoice 384, self-billed 389, ...) are not supported.

export const DOCUMENT_TYPE_CODES = ['380', '381'] as const;
export type DocumentTypeCode = (typeof DOCUMENT_TYPE_CODES)[number];

export interface DocumentTypeInfo {
  readonly code: DocumentTypeCode;
  readonly name: { readonly de: string; readonly en: string };
  readonly isCreditNote: boolean;
}

export const DOCUMENT_TYPES: Readonly<Record<DocumentTypeCode, DocumentTypeInfo>> = {
  '380': { code: '380', name: { de: 'Rechnung', en: 'Invoice' }, isCreditNote: false },
  // "Gutschrift" is NOT the German word for 381: in German VAT law it is an invoice issued by the buyer (self-billing,
  // § 14 Abs. 2 Satz 5 UStG). A seller's 381 is a Rechnungskorrektur, or a Stornorechnung when it cancels an invoice.
  '381': {
    code: '381',
    name: { de: 'Rechnungskorrektur', en: 'Corrective invoice' },
    isCreditNote: true,
  },
};

export const isCreditNote = (code: DocumentTypeCode): boolean => DOCUMENT_TYPES[code].isCreditNote;
