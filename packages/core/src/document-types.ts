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
  '381': { code: '381', name: { de: 'Gutschrift', en: 'Credit note' }, isCreditNote: true },
};

export const isCreditNote = (code: DocumentTypeCode): boolean => DOCUMENT_TYPES[code].isCreditNote;
