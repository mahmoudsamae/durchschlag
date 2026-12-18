import type { TextModel } from '@durchschlag/core';

// What a human reader can see (ADR-0015). The readers mark text that is hidden (DOCX vanish, white or near-white
// colour, under 4 pt, PDF invisible render mode or outside the page). Hidden text is the classic carrier of a
// prompt injection and of fake values, so no tier ever reads it: rules and model get the visible model only, and the
// number of removed blocks and cells is recorded next to the extraction. Stricter than flagging: a value cannot be
// taken from text that is not there.

export interface VisibleModel {
  readonly model: TextModel;
  /** Blocks and cells removed because they are hidden. */
  readonly hidden: number;
}

export function visibleOnly(model: TextModel): VisibleModel {
  let hidden = 0;
  const items: TextModel['items'][number][] = [];
  for (const item of model.items) {
    if (item.kind === 'block') {
      if (item.hidden) hidden++;
      else items.push(item);
      continue;
    }
    // A hidden cell is blanked, not removed: the columns after it keep their index.
    const rows = item.rows
      .map((row) =>
        row.map((cell) => {
          if (!cell.hidden) return cell;
          hidden++;
          const blanked = { ...cell, text: '' };
          delete blanked.hidden;
          return blanked;
        }),
      )
      .filter((row) => row.some((cell) => cell.text.trim() !== ''));
    if (rows.length > 0) items.push({ ...item, rows });
  }
  return { model: hidden === 0 ? model : { ...model, items }, hidden };
}
