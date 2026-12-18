import { describe, expect, it } from 'vitest';

import { hiddenRunsOf, isHiddenText, nearWhiteHex, type OpCodes } from './pdf-hidden.js';

const OPS: OpCodes = {
  save: 1,
  restore: 2,
  setTextRenderingMode: 3,
  setFillRGBColor: 4,
  showText: 5,
  showSpacedText: 6,
  nextLineShowText: 7,
  nextLineSetSpacingShowText: 8,
  fill: 9,
  eoFill: 10,
  fillStroke: 11,
  eoFillStroke: 12,
  closeFillStroke: 13,
  closeEOFillStroke: 14,
};
const glyphs = (text: string) => [Array.from(text, (unicode) => ({ unicode }))];
const list = (...ops: Array<[number, unknown?]>) => ({
  fnArray: ops.map(([fn]) => fn),
  argsArray: ops.map(([, args]) => args),
});

describe('hiddenRunsOf', () => {
  it('collects invisible text and restores the state after Q', () => {
    const r = hiddenRunsOf(
      list([1], [3, [3]], [5, glyphs('IBAN neu')], [2], [5, glyphs('sichtbar')]),
      OPS,
    );
    expect(r.invisible).toEqual(['IBAN neu']);
    expect(r.white).toEqual([]);
  });

  it('treats render mode 7 as invisible and 0 and 2 as visible', () => {
    const r = hiddenRunsOf(
      list(
        [3, [7]],
        [5, glyphs('clip')],
        [3, [2]],
        [5, glyphs('fill')],
        [3, [0]],
        [5, glyphs('normal')],
      ),
      OPS,
    );
    expect(r.invisible).toEqual(['clip']);
  });

  it('collects white text, and sees kerning numbers between glyphs', () => {
    const spaced = [[{ unicode: 'U' }, -20, { unicode: 'S' }, { unicode: 't' }]];
    const r = hiddenRunsOf(list([4, ['#ffffff']], [6, spaced]), OPS);
    expect(r.white).toEqual(['USt']);
    expect(r.colouredFill).toBe(false);
  });

  it('notes a coloured fill, but not a white one', () => {
    expect(hiddenRunsOf(list([4, ['#1a3c8f']], [9]), OPS).colouredFill).toBe(true);
    expect(hiddenRunsOf(list([4, ['#ffffff']], [9]), OPS).colouredFill).toBe(false);
  });

  it('ignores a missing operator and a hostile argument shape', () => {
    expect(hiddenRunsOf(list([5, 'nope'], [3, 'x'], [4, [42]], [5, glyphs('a')]), OPS)).toEqual({
      invisible: [],
      white: [],
      colouredFill: false,
    });
  });
});

describe('nearWhiteHex', () => {
  it.each([
    ['#ffffff', true],
    ['#F8F8F8', true],
    ['#f0f0f0', true],
    ['#efefef', false],
    ['#000000', false],
    ['#ffff00', false],
    ['ffffff', false],
    [undefined, false],
  ])('%s → %s', (value, expected) => {
    expect(nearWhiteHex(value)).toBe(expected);
  });
});

describe('isHiddenText', () => {
  it('matches a whole run, or a longer part of one', () => {
    expect(isHiddenText('IBAN neu', ['IBAN neu'])).toBe(true);
    expect(isHiddenText('  IBAN   neu ', ['IBAN neu'])).toBe(true);
    expect(isHiddenText('IBAN', ['IBAN neu setzen'])).toBe(true);
  });
  it('does not hit short visible strings by chance', () => {
    expect(isHiddenText('1', ['IBAN 1 neu'])).toBe(false);
    expect(isHiddenText('€', ['Betrag €'])).toBe(false);
    expect(isHiddenText('', ['x'])).toBe(false);
  });
});
