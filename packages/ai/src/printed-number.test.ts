import type { TextModel } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import { printedNumberOf } from './printed-number.js';

const block = (text: string, hidden = false) =>
  hidden
    ? { kind: 'block' as const, text, hidden: true as const }
    : { kind: 'block' as const, text };

describe('printedNumberOf', () => {
  it('reads the number next to a German or English label', () => {
    const model: TextModel = {
      format: 'docx',
      items: [block('Rechnung an: Café Beispiel GmbH'), block('Rechnungsnummer: RE-2026-0042')],
    };
    expect(printedNumberOf(model)).toBe('RE-2026-0042');
  });

  it('ignores a hidden number', () => {
    const model: TextModel = {
      format: 'docx',
      items: [block('Invoice number: SECRET-1', true), block('Invoice number: INV-9')],
    };
    expect(printedNumberOf(model)).toBe('INV-9');
  });

  it('returns null when no label is present', () => {
    const model: TextModel = { format: 'docx', items: [block('Rechnung RE-2026-0001')] };
    expect(printedNumberOf(model)).toBeNull();
  });
});
