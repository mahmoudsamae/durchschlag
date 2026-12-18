// Hidden text in a PDF page (ADR-0015). Pure: works on pdfjs's operator list, so it is tested without a PDF.
//
// pdfjs's text content has no colour and no render mode, so the operator list is walked as well: the graphics state
// (`q`/`Q`), the text render mode (`Tr`) and the fill colour (`rg`, `g`, ...) are tracked, and the text of every show
// operator is collected with the state it was shown in.
//  - render mode 3 (neither fill nor stroke) or 7 (clip only): invisible, always hidden;
//  - a near-white fill colour (every channel at least 0xF0): hidden, unless the page paints any coloured fill, because
//    white text on a coloured band (a table header) is normal. Honest limit: a coloured rectangle elsewhere on the
//    page switches that check off for the page; invisible, tiny and off-page text is checked regardless.
// A text item is matched to a hidden run by its string, so a visible string that equals a hidden one is hidden too:
// the error is on the safe side.

export interface OperatorListLike {
  readonly fnArray: ArrayLike<number>;
  readonly argsArray: ArrayLike<unknown>;
}

export type OpCodes = Readonly<Record<string, number>>;

export interface HiddenRuns {
  /** Text shown in an invisible render mode. */
  readonly invisible: readonly string[];
  /** Text shown with a near-white fill. */
  readonly white: readonly string[];
  /** The page paints at least one fill that is not near-white. */
  readonly colouredFill: boolean;
}

const SHOW = [
  'showText',
  'showSpacedText',
  'nextLineShowText',
  'nextLineSetSpacingShowText',
] as const;
const FILL = [
  'fill',
  'eoFill',
  'fillStroke',
  'eoFillStroke',
  'closeFillStroke',
  'closeEOFillStroke',
] as const;

export function nearWhiteHex(value: unknown): boolean {
  const m =
    typeof value === 'string' ? value.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i) : null;
  return !!m && [m[1], m[2], m[3]].every((h) => parseInt(h ?? '0', 16) >= 0xf0);
}

/** The characters of a show operator's glyph list (numbers in it are kerning). */
function textOf(args: unknown): string {
  const list = Array.isArray(args)
    ? (args.find((a) => Array.isArray(a)) as unknown[] | undefined)
    : undefined;
  if (!list) return '';
  let out = '';
  for (const glyph of list) {
    if (glyph && typeof glyph === 'object' && 'unicode' in glyph) {
      const u = (glyph as { unicode?: unknown }).unicode;
      if (typeof u === 'string') out += u;
    }
  }
  return out;
}

export const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();

export function hiddenRunsOf(list: OperatorListLike, ops: OpCodes): HiddenRuns {
  const is = (fn: number, names: readonly string[]) => names.some((n) => ops[n] === fn);
  let state = { mode: 0, white: false };
  const stack: Array<typeof state> = [];
  const invisible: string[] = [];
  const white: string[] = [];
  let colouredFill = false;
  for (let i = 0; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i] ?? -1;
    const args = list.argsArray[i];
    if (fn === ops['save']) stack.push({ ...state });
    else if (fn === ops['restore']) state = stack.pop() ?? state;
    else if (fn === ops['setTextRenderingMode']) {
      const mode = Array.isArray(args) ? Number(args[0]) : 0;
      state = { ...state, mode: Number.isFinite(mode) ? mode : 0 };
    } else if (fn === ops['setFillRGBColor']) {
      state = { ...state, white: nearWhiteHex(Array.isArray(args) ? args[0] : undefined) };
    } else if (is(fn, FILL)) {
      if (!state.white) colouredFill = true;
    } else if (is(fn, SHOW)) {
      const text = normalize(textOf(args));
      if (!text) continue;
      if (state.mode === 3 || state.mode === 7) invisible.push(text);
      else if (state.white && [0, 2, 4, 6].includes(state.mode)) white.push(text);
    }
  }
  return { invisible, white, colouredFill };
}

/** Whether a text item's string is part of a hidden run (exact, or contained when long enough not to hit by chance). */
export function isHiddenText(text: string, runs: readonly string[]): boolean {
  const t = normalize(text);
  if (!t) return false;
  return runs.some((r) => r === t || (t.length >= 4 && r.includes(t)));
}
