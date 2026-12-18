import { TEXT_MODEL_LIMITS, type TextCell, type TextModel } from '@durchschlag/core';

// Text items of a PDF page → blocks and tables (ADR-0014). Pure, so it is tested without a PDF. A PDF has no
// paragraphs or tables, only positioned strings; this rebuilds lines and columns from their geometry:
//  - items whose baselines are within half a line height form one line;
//  - inside a line, a horizontal gap wider than 0.8 of the font size starts a new cell (a word space is about
//    0.3, justified text stays below 0.6; table columns that sit close, like "Pos" and "Bezeichnung", are wider);
//  - a line with one cell is a block; consecutive lines with two or more cells form a table.

export interface PdfTextItem {
  readonly text: string;
  /** Left edge and baseline, in points, y from the TOP of the page. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  /** Font size in points (the text matrix scale). */
  readonly height: number;
}

interface Line {
  y: number;
  height: number;
  items: PdfTextItem[];
}

const round = (n: number) => Math.round(n * 10) / 10;

function linesOf(items: readonly PdfTextItem[]): Line[] {
  const sorted = items
    .filter((i) => i.text.trim() !== '')
    .slice()
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: Line[] = [];
  for (const item of sorted) {
    const last = lines.at(-1);
    if (
      last &&
      Math.abs(item.y - last.y) <= Math.max(1, 0.5 * Math.max(last.height, item.height))
    ) {
      last.items.push(item);
      last.height = Math.max(last.height, item.height);
    } else {
      lines.push({ y: item.y, height: item.height, items: [item] });
    }
  }
  for (const line of lines) line.items.sort((a, b) => a.x - b.x);
  return lines;
}

function cellsOf(line: Line, page: number): TextCell[] {
  const cells: TextCell[] = [];
  let text = '';
  let x = 0;
  let end = -Infinity;
  const flush = () => {
    const t = text.replace(/\s+/g, ' ').trim().slice(0, TEXT_MODEL_LIMITS.maxItemChars);
    if (t) cells.push({ text: t, page, x: round(x), y: round(line.y) });
  };
  for (const item of line.items) {
    const gap = item.x - end;
    if (text === '' || gap > 0.8 * line.height) {
      flush();
      text = item.text;
      x = Math.max(0, item.x);
    } else {
      text += gap > 0.15 * line.height ? ` ${item.text}` : item.text;
    }
    end = Math.max(end, item.x + item.width);
  }
  flush();
  return cells;
}

/** One page's items → model items, in reading order (top to bottom). */
export function layoutPage(items: readonly PdfTextItem[], page: number): TextModel['items'] {
  const out: TextModel['items'][number][] = [];
  let table: TextCell[][] | null = null;
  for (const line of linesOf(items)) {
    const cells = cellsOf(line, page);
    if (cells.length === 0) continue;
    if (cells.length === 1) {
      table = null;
      const [cell] = cells as [TextCell];
      out.push({ kind: 'block', text: cell.text, page, x: cell.x, y: cell.y });
    } else {
      if (!table) {
        table = [];
        out.push({ kind: 'table', page, rows: table });
      }
      table.push(cells);
    }
  }
  return out;
}

/** The same items, every block and cell marked hidden (ADR-0015): hidden text is laid out apart from visible text. */
export function markHidden(items: TextModel['items']): TextModel['items'] {
  return items.map((item) =>
    item.kind === 'block'
      ? { ...item, hidden: true as const }
      : {
          ...item,
          rows: item.rows.map((row) => row.map((cell) => ({ ...cell, hidden: true as const }))),
        },
  );
}
