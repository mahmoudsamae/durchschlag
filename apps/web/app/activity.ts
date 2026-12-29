// The recent events of the dashboard, grouped by minute for reading. Display only: the audit rows and their times stay
// as they are, and every group shows the real time of its latest event.

export interface ActivityEvent {
  readonly seq: number;
  /** The audit action, e.g. "invoice.finalized". */
  readonly action: string;
  readonly atMs: number;
}

export interface ActivityGroup {
  readonly key: number;
  /** The latest event of the group. */
  readonly atMs: number;
  readonly items: readonly { readonly action: string; readonly count: number }[];
}

const MINUTE = 60_000;

/** `events` newest first. At most `maxLines` lines in all; equal events of a minute share one line. */
export function groupActivity(
  events: readonly ActivityEvent[],
  maxLines: number,
): readonly ActivityGroup[] {
  const groups: { key: number; atMs: number; items: { action: string; count: number }[] }[] = [];
  let lines = 0;
  for (const event of events) {
    let group = groups.at(-1);
    if (!group || Math.floor(group.atMs / MINUTE) !== Math.floor(event.atMs / MINUTE)) {
      if (lines === maxLines) break;
      group = { key: event.seq, atMs: event.atMs, items: [] };
      groups.push(group);
    }
    const same = group.items.find((item) => item.action === event.action);
    if (same) same.count += 1;
    else {
      if (lines === maxLines) break;
      group.items.push({ action: event.action, count: 1 });
      lines += 1;
    }
  }
  return groups;
}

/** An average over a handful of invoices says nothing, so the figure waits for this many. */
export const MIN_PROCESSED = 5;

export type ProcessingTime =
  | { readonly kind: 'too-few'; readonly missing: number }
  | { readonly kind: 'under-a-minute' }
  | { readonly kind: 'minutes'; readonly minutes: number };

export function processingTime(count: number, averageMs: number | null): ProcessingTime {
  if (count < MIN_PROCESSED || averageMs === null)
    return { kind: 'too-few', missing: Math.max(1, MIN_PROCESSED - count) };
  if (averageMs < MINUTE) return { kind: 'under-a-minute' };
  return { kind: 'minutes', minutes: Math.round(averageMs / MINUTE) };
}
