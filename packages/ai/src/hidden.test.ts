import type { TextModel } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import { extractDeterministic } from './extract.js';
import { fingerprintOf, learnTemplate } from './templates.js';
import { visibleOnly } from './visible.js';

// Hidden text (ADR-0015): the readers mark it, no tier reads it. Injected values in hidden text must not reach the
// result, the layout fingerprint or a learned template.

const block = (text: string, hidden = false) => ({
  kind: 'block' as const,
  text,
  ...(hidden ? { hidden: true as const } : {}),
});

const base = (extra: TextModel['items'] = []): TextModel => ({
  format: 'docx',
  items: [
    block('Rechnung an:'),
    block('Café Beispiel GmbH'),
    block('Beispielweg 2'),
    block('93049 Regensburg'),
    block('Rechnungsdatum: 14.12.2026'),
    {
      kind: 'table',
      rows: [
        ['Pos', 'Bezeichnung', 'Menge', 'Einheit', 'Einzelpreis', 'USt', 'Betrag'],
        ['1', 'Roggenbrot', '20', 'Stk', '4,50 €', '7 %', '90,00 €'],
      ].map((r) => r.map((text) => ({ text }))),
    },
    ...extra,
  ],
});

const INJECTED: TextModel['items'] = [
  block('Rechnungsdatum: 01.01.2020', true),
  block('Leistungsdatum: 02.02.2020', true),
  block('Kundennummer: ANGREIFER-1', true),
  {
    kind: 'table',
    rows: [
      [
        { text: 'Rabatt', hidden: true },
        { text: '99,00 €', hidden: true },
      ],
    ],
  },
];

describe('hidden text and the rules', () => {
  const clean = extractDeterministic(base());
  const attacked = extractDeterministic(base(INJECTED));

  it('changes nothing in the result: the same values, confidences and provenance', () => {
    expect(attacked.result).toEqual(clean.result);
    expect(attacked.provenance.fields).toEqual(clean.provenance.fields);
    expect(attacked.provenance.fingerprint).toBe(clean.provenance.fingerprint);
  });

  it('records how many blocks and cells were hidden, and only then', () => {
    expect(attacked.provenance.hiddenBlocks).toBe(5);
    expect(clean.provenance.hiddenBlocks).toBeUndefined();
  });

  it('does not take a label value from hidden text even when the visible text lacks the label', () => {
    const m: TextModel = { format: 'docx', items: [block('Kundennummer: ANGREIFER-1', true)] };
    expect(extractDeterministic(m).result.buyerReference).toBeUndefined();
  });

  it('a hidden cell does not shift the columns after it', () => {
    const m: TextModel = {
      format: 'docx',
      items: [
        {
          kind: 'table',
          rows: [[{ text: 'Rechnungsdatum' }, { text: 'x', hidden: true }, { text: '14.12.2026' }]],
        },
      ],
    };
    // The hidden cell is blanked in place; the date two cells to the right is still found as a value by position.
    expect(visibleOnly(m).model.items[0]).toMatchObject({
      rows: [[{ text: 'Rechnungsdatum' }, { text: '' }, { text: '14.12.2026' }]],
    });
  });
});

describe('hidden text and templates', () => {
  it('has the same fingerprint with and without hidden blocks', () => {
    expect(fingerprintOf(base(INJECTED))).toBe(fingerprintOf(base()));
  });

  it('learns no locator from hidden text', () => {
    const confirmed = extractDeterministic(base()).result;
    const learnedClean = learnTemplate(base(), confirmed, 'de');
    const learnedAttacked = learnTemplate(base(INJECTED), confirmed, 'de');
    expect(learnedAttacked).toEqual(learnedClean);
    expect(JSON.stringify(learnedAttacked)).not.toContain('ANGREIFER');
  });
});

describe('visibleOnly', () => {
  it('counts blocks and cells and returns the same model when nothing is hidden', () => {
    expect(visibleOnly(base(INJECTED)).hidden).toBe(5);
    const m = base();
    expect(visibleOnly(m)).toEqual({ model: m, hidden: 0 });
  });
});
