import { describe, expect, it } from 'vitest';

import { DOCUMENT_TYPE_CODES, DOCUMENT_TYPES, isCreditNote } from './document-types.js';

describe('document types (UNTDID 1001 subset)', () => {
  it('supports exactly invoice (380) and credit note (381)', () => {
    expect([...DOCUMENT_TYPE_CODES]).toEqual(['380', '381']);
  });

  it('names both types in German and English', () => {
    expect(DOCUMENT_TYPES['380'].name).toEqual({ de: 'Rechnung', en: 'Invoice' });
    expect(DOCUMENT_TYPES['381'].name).toEqual({
      de: 'Rechnungskorrektur',
      en: 'Corrective invoice',
    });
  });

  it('knows which type is a credit note', () => {
    expect(isCreditNote('380')).toBe(false);
    expect(isCreditNote('381')).toBe(true);
  });
});
