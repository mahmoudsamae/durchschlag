// Accounting CSV (ADR-0018): semicolon, UTF-8 BOM, German decimal comma. Cells that a spreadsheet would treat as a
// formula get a leading apostrophe (OWASP CSV injection). RFC 4180 quoting.

const BOM = '\uFEFF';
const INJECT = /^[=+\-@\t\r]/;

export function csvCell(value: string): string {
  const guarded = INJECT.test(value) ? `'${value}` : value;
  if (/[;"\n\r]/.test(guarded) || guarded.startsWith("'")) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}

export function csvRow(cells: readonly string[]): string {
  return cells.map(csvCell).join(';');
}

export function csvDocument(
  header: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  return `${BOM}${[csvRow(header), ...rows.map(csvRow)].join('\r\n')}\r\n`;
}
