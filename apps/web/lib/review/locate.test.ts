import { describe, expect, it } from 'vitest';

import { candidates, indexPage, locateValue, type TextItem } from './locate';

/** A text item at (x, y) with 6 pt per character and 10 pt font height. */
const item = (str: string, x: number, y: number, hasEOL = false): TextItem => ({
  str,
  transform: [10, 0, 0, 10, x, y],
  width: str.length * 6,
  height: 10,
  hasEOL,
});

// A cut-down invoice page: header, two lines with the same quantity, totals.
const PAGE: TextItem[] = [
  item('Rechnung', 50, 800, true),
  item('Datum', 50, 780),
  item('14.12.2026', 120, 780, true),
  item('USt-IdNr.: DE987654328', 50, 760, true),
  item('1', 50, 700),
  item('Roggenbrot 1 kg', 70, 700),
  item('20', 300, 700),
  item('4,50\u00a0€', 360, 700),
  item('7 %', 420, 700),
  item('90,00 €', 480, 700, true),
  item('2', 50, 680),
  item('Brötchen', 70, 680),
  item('20', 300, 680),
  item('1,20 €', 360, 680),
  item('7 %', 420, 680),
  item('24,00 €', 480, 680, true),
  item('3', 50, 660),
  item('Lieferpauschale', 70, 660),
  item('1', 300, 660),
  item('85,00 €', 360, 660),
  item('19 %', 420, 660),
  item('85,00 €', 480, 660, true),
  item('Gesamt brutto', 300, 600),
  item('1.234,56 €', 480, 600, true),
];

describe('candidates', () => {
  it('spells values the way a German invoice prints them', () => {
    expect(candidates('2026-12-14', 'date')).toEqual(['14.12.2026', '2026-12-14']);
    expect(candidates('1234.56', 'amount')).toEqual(['1.234,56']);
    expect(candidates('85', 'price')).toEqual(['85,00', '85']);
    expect(candidates('32.50', 'quantity')).toEqual(['32,5']);
    expect(candidates('7', 'rate')).toEqual(['7 %', '7%']);
    expect(candidates('  ', 'text')).toEqual([]);
  });
});

describe('indexPage', () => {
  it('separates items so that neighbours do not merge into one word', () => {
    expect(indexPage([item('Menge', 0, 0), item('20', 40, 0)]).text).toBe('menge 20 ');
  });
});

describe('locateValue', () => {
  it('finds a date by its German spelling', () => {
    expect(locateValue([PAGE], '2026-12-14', 'date')).toMatchObject({ page: 1, x: 120, y: 778 });
  });

  it('finds a value inside a longer item and narrows the box to its characters', () => {
    const box = locateValue([PAGE], 'DE987654328', 'text');
    // "USt-IdNr.: " is 11 characters of 6 pt each.
    expect(box).toMatchObject({ page: 1, x: 50 + 11 * 6, width: 11 * 6 });
  });

  it('is case and whitespace insensitive (NBSP before the euro sign)', () => {
    expect(locateValue([PAGE], 'roggenbrot 1 KG', 'text')).toMatchObject({ x: 70, y: 698 });
    expect(locateValue([PAGE], '4.50', 'price')).toMatchObject({ x: 360 });
  });

  it('does not match part of a longer number', () => {
    // "1" exists only inside "1.234,56", "14.12.2026", "Roggenbrot 1 kg" and as line numbers 1 and quantity 1.
    const box = locateValue([PAGE], '234', 'quantity');
    expect(box).toBeUndefined();
    expect(locateValue([PAGE], '0.2', 'quantity')).toBeUndefined();
  });

  it('uses the anchor to pick the quantity in the right row', () => {
    const second = locateValue([PAGE], 'Brötchen', 'text');
    expect(second).toBeDefined();
    expect(locateValue([PAGE], '20', 'quantity', { near: second })).toMatchObject({
      x: 300,
      y: 678,
    });
  });

  it('prefers the left-most match in the row: unit price before the equal net amount', () => {
    const third = locateValue([PAGE], 'Lieferpauschale', 'text');
    expect(locateValue([PAGE], '85.00', 'price', { near: third })).toMatchObject({ x: 360 });
  });

  it('finds grouped amounts', () => {
    expect(locateValue([PAGE], '1234.56', 'amount')).toMatchObject({ x: 480, y: 598 });
  });

  it('searches every page and reports the page number', () => {
    const page2 = [item('Seite 2', 50, 800), item('Übertrag 1.234,56 €', 50, 700)];
    expect(locateValue([[item('nichts', 0, 0)], page2], '1234.56', 'amount')).toMatchObject({
      page: 2,
    });
  });

  it('returns undefined for values that are not printed', () => {
    expect(locateValue([PAGE], 'Croissant', 'text')).toBeUndefined();
    expect(locateValue([], '20', 'quantity')).toBeUndefined();
  });
});
