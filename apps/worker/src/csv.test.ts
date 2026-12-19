import { describe, expect, it } from 'vitest';

import { csvCell, csvDocument } from './csv.js';

describe('csvCell', () => {
  it('prefixes formula-like cells and quotes them', () => {
    expect(csvCell('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(csvCell('+49 941 5550100')).toBe(`"'+49 941 5550100"`);
  });

  it('leaves ordinary text alone and quotes separators', () => {
    expect(csvCell('Café Beispiel GmbH')).toBe('Café Beispiel GmbH');
    expect(csvCell('a;b')).toBe('"a;b"');
  });

  it('starts with a UTF-8 BOM', () => {
    expect(csvDocument(['a'], [['b']]).startsWith('\uFEFF')).toBe(true);
  });
});
