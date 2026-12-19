/** A PostgreSQL `date` as `YYYY-MM-DD`. node-pg returns a Date at local midnight, so UTC ISO would shift the day. */
export function calendarDate(value: Date | string): string {
  if (typeof value === 'string') return value.slice(0, 10);
  const y = value.getFullYear();
  const m = String(value.getMonth() + 1).padStart(2, '0');
  const d = String(value.getDate()).padStart(2, '0');
  return `${String(y)}-${m}-${d}`;
}
