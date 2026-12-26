import { describe, expect, it } from 'vitest';

import type { Row } from './rows.js';
import { findSkonto } from './skonto.js';

const rows = (...lines: string[]): Row[] =>
  lines.map((text, index) => ({
    index,
    table: null,
    cells: [{ text, col: 0, numeric: false, x: undefined, page: undefined }],
  }));

const two = [{ days: 14, percent: '2' }];

describe('Skonto wording', () => {
  it.each([
    ['2 % Skonto bei Zahlung innerhalb von 14 Tagen', two],
    ['Bei Zahlung innerhalb von 14 Tagen gewähren wir 2% Skonto.', two],
    ['Zahlbar innerhalb 14 Tagen mit 2 % Skonto, 30 Tage netto.', two],
    ['Zahlbar in 30 Tagen netto, innerhalb 14 Tagen 2 Prozent Skonto.', two],
    ['Skonto: 2,00 % / 14 Tage', two],
    ['2% cash discount for payment within 14 days, net 30 days.', two],
    ['Zahlbar in 8 Tagen mit 2,5% Skonto', [{ days: 8, percent: '2.5' }]],
    [
      '3 % Skonto innerhalb von 7 Tagen, 2 % innerhalb von 14 Tagen.',
      [
        { days: 7, percent: '3' },
        { days: 14, percent: '2' },
      ],
    ],
    ['Betrag inkl. 19 % MwSt. Bei Zahlung in 14 Tagen 2 % Skonto.', two],
  ])('reads %s', (line, expected) => {
    expect(findSkonto(rows(line))).toEqual(expected);
  });

  it('reads a sentence that runs over two lines, and says it once when it appears twice', () => {
    expect(
      findSkonto(rows('Bei Zahlung innerhalb von 14 Tagen', 'gewähren wir 2 % Skonto.')),
    ).toEqual(two);
    expect(findSkonto(rows('2 % Skonto bei Zahlung', 'innerhalb von 14 Tagen.'))).toEqual(two);
    expect(findSkonto(rows('2 % Skonto in 14 Tagen.', 'x', '2 % Skonto in 14 Tagen.'))).toEqual(
      two,
    );
  });

  it.each([
    'Zahlbar innerhalb von 14 Tagen ohne Abzug.',
    'Kein Skonto. Zahlbar in 14 Tagen.',
    'Ein Skontoabzug ist nicht möglich, auch nicht 2 % in 14 Tagen.',
    'Ohne Skonto zahlbar in 14 Tagen, 2 % Verzugszinsen.',
    'No discount: 2% late fee after 14 days.',
    '2 % Skonto wurden bereits abgezogen, zahlbar in 14 Tagen.',
    'Skontofähig: Material. Zahlbar in 14 Tagen.',
    '2 % Skonto bei Zahlung bis 28.12.2026.',
    'Skonto nach Vereinbarung.',
    '2 % oder 3 % Skonto in 14 Tagen.',
    '2 % Skonto in 7 Tagen, 3 % Skonto in 14 Tagen.',
    '100 % Skonto in 14 Tagen.',
    'Lieferung in 14 Tagen.',
  ])('says nothing for %s', (line) => {
    expect(findSkonto(rows(line))).toEqual([]);
  });

  it('says nothing when two places disagree', () => {
    expect(findSkonto(rows('2 % Skonto in 14 Tagen.', '3 % Skonto in 10 Tagen.'))).toEqual([]);
  });
});
