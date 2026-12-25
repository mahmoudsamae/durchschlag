// Leitweg-ID: the routing address of a public buyer in Germany, written into BT-10. Source: "Leitweg-ID
// Format-Spezifikation", Version 2.0.2 of 28.07.2021 (Koordinierungsstelle für IT-Standards), chapters 2.1 to 2.4:
//   - coarse address: 2, 3, 5, 8, 9 or 12 digits (state or federal key, district, county, municipality); the first two
//     are 01 to 16 (Länder) or 99 (Bund)
//   - fine address (optional): up to 30 letters or digits, not case sensitive, preceded by "-"
//   - check digits: "-" and two digits, ISO/IEC 7064 MOD 97-10 over coarse and fine address without the hyphens,
//     letters replaced by A=10 .. Z=35
// `isLeitwegId` (target-format.ts, frozen) only looks at the shape and decides which format is offered. This function
// is the full check, used where the user says "this is a Leitweg-ID".

export type LeitwegProblem = 'format' | 'state' | 'check';

const SHAPE = /^(\d+)(?:-([0-9A-Z]{1,30}))?-(\d{2})$/;
const COARSE_LENGTHS: ReadonlySet<number> = new Set([2, 3, 5, 8, 9, 12]);

/** Canonical form: trimmed, upper case. */
export const normalizeLeitwegId = (value: string): string => value.trim().toUpperCase();

/** Remainder mod 97 of a string of digits and letters, letters counting as two digits (A = 10). */
function mod97(text: string): number {
  let remainder = 0;
  for (const char of text) {
    const code = char.charCodeAt(0);
    const value = code >= 65 ? code - 55 : code - 48;
    remainder = (remainder * (value > 9 ? 100 : 10) + value) % 97;
  }
  return remainder;
}

/** The two check digits of a coarse and fine address (hyphens not included). */
export const leitwegCheckDigits = (coarse: string, fine = ''): string =>
  String(98 - mod97(`${coarse}${fine.toUpperCase()}00`)).padStart(2, '0');

/** Undefined when the Leitweg-ID is right, otherwise what is wrong with it. */
export function checkLeitwegId(value: string): LeitwegProblem | undefined {
  const match = SHAPE.exec(normalizeLeitwegId(value));
  if (!match) return 'format';
  const [, coarse = '', fine = '', check = ''] = match;
  if (!COARSE_LENGTHS.has(coarse.length)) return 'format';
  const state = Number(coarse.slice(0, 2));
  if (!((state >= 1 && state <= 16) || state === 99)) return 'state';
  return leitwegCheckDigits(coarse, fine) === check ? undefined : 'check';
}
