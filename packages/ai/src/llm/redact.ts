// Redaction before anything is sent to a model (ADR-0015, data minimisation). We never extract an IBAN, a BIC or a
// card number (ADR-0001), so the model has no use for them. Pure and conservative: a false positive costs one
// redacted token, a miss sends a number we did not need to send.
//
//  - IBAN: country letters and two check digits, then the rest up to the country's length, written compact or in
//    groups separated by spaces, dashes or dots, in any letter case ("de89 3704-0044 0532 0130 00"). The checksum is
//    NOT required: a mistyped IBAN is still one.
//  - BIC: eight or eleven characters (4 letters, 2 letters, 2 alphanumerics, optional 3), only after a label
//    (BIC, SWIFT, Swift-Code, BIC/SWIFT), because a bare 8-letter word like "RECHNUNG" has the same shape.
//  - Card number: 13 to 19 digits in groups separated by spaces or dashes that pass the Luhn check.
// The marker carries no part of the value.

export const REDACTED = '[REDACTED]';

export interface Redacted {
  readonly text: string;
  /** How many values were replaced. A count, never a value. */
  readonly count: number;
}

const NBSP = ' ';
const BIC_LABEL = new RegExp(
  `\\b((?:bic|swift)(?:[ ${NBSP}/-]*(?:code|swift|bic))?[ ${NBSP}]*[:#]?[ ${NBSP}]*)` +
    '([A-Za-z]{4}[A-Za-z]{2}[A-Za-z0-9]{2}(?:[A-Za-z0-9]{3})?)\\b',
  'gi',
);
const CARD = /\b\d(?:[ -]?\d){12,18}\b/g;
// Head of an IBAN: country letters and check digits. The rest is read by `ibanEnd`.
const IBAN_HEAD = new RegExp(`\\b[A-Za-z]{2}\\d{2}(?=[ ${NBSP}.-]?[A-Za-z0-9])`, 'g');

// Length of an IBAN by country (SWIFT IBAN registry). With the length known, the number ends exactly where it ends and
// the words after it stay. Other country codes use the structure fallback in `ibanEnd`.
const LENGTH: Readonly<Record<string, number>> = Object.fromEntries(
  (
    'AD24 AE23 AL28 AT20 AZ28 BA20 BE16 BG22 BH22 BR29 BY28 CH21 CR22 CY28 CZ24 DE22 DK18 DO28 EE20 EG29 ES24 FI18 ' +
    'FO18 FR27 GB22 GE22 GI23 GL18 GR27 GT28 HR21 HU28 IE22 IL23 IQ23 IS26 IT27 JO30 KW30 KZ20 LB28 LC32 LI21 LT20 ' +
    'LU20 LV21 MC27 MD24 ME22 MK19 MR27 MT31 MU30 NL18 NO15 PK24 PL28 PS29 PT25 QA29 RO24 RS22 SA24 SC31 SE24 SI19 ' +
    'SK24 SM27 ST25 SV28 TL23 TN24 TR26 UA29 VA22 VG24 XK20'
  )
    .split(' ')
    .map((e) => [e.slice(0, 2), Number(e.slice(2))]),
);

const isSeparator = (c: string | undefined) => c === ' ' || c === NBSP || c === '-' || c === '.';
const isAlnum = (c: string | undefined) => c !== undefined && /^[A-Za-z0-9]$/.test(c);

/**
 * Index just after an IBAN that starts at `start` (country letters and check digits already matched), or -1.
 * Characters are read until the country's length is reached, with at most one separator between two characters.
 * An unknown country: groups of four, then a last group of digits only (so a following word is not taken along).
 */
function ibanEnd(text: string, start: number): number {
  const country = text.slice(start, start + 2).toUpperCase();
  const wanted = LENGTH[country];
  let i = start + 4;
  let taken = 4;
  let lastAlnum = i;
  const next = () => {
    if (isSeparator(text[i]) && isAlnum(text[i + 1])) i++;
    if (!isAlnum(text[i])) return false;
    i++;
    taken++;
    lastAlnum = i;
    return true;
  };
  if (wanted !== undefined) {
    while (taken < wanted) if (!next()) return -1;
    return lastAlnum;
  }
  // Unknown country: 2 to 7 full groups of four, then optionally 1 to 3 digits.
  let groups = 0;
  while (groups < 7) {
    const save = { i, taken, lastAlnum };
    let ok = true;
    for (let k = 0; k < 4 && ok; k++) ok = next();
    if (!ok) {
      ({ i, taken, lastAlnum } = save);
      break;
    }
    groups++;
  }
  if (groups < 2) return -1;
  const save = { i, taken, lastAlnum };
  let digits = 0;
  while (digits < 3 && /\d/.test(text[isSeparator(text[i]) ? i + 1 : i] ?? '') && next()) digits++;
  if (digits === 0) ({ i, taken, lastAlnum } = save);
  return taken >= 15 ? lastAlnum : -1;
}

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Replaces every IBAN; returns the new text and how many were replaced. */
function redactIbans(input: string): { text: string; count: number } {
  let out = '';
  let from = 0;
  let count = 0;
  for (const m of input.matchAll(IBAN_HEAD)) {
    const start = m.index;
    if (start < from) continue;
    const end = ibanEnd(input, start);
    if (end < 0) continue;
    const candidate = input.slice(start, end);
    // A known country is enough; an unknown one needs real digits, so that ordinary words do not match.
    if (
      LENGTH[candidate.slice(0, 2).toUpperCase()] === undefined &&
      (candidate.match(/\d/g) ?? []).length < 8
    )
      continue;
    out += input.slice(from, start) + REDACTED;
    from = end;
    count++;
  }
  return { text: out + input.slice(from), count };
}

export function redact(input: string): Redacted {
  const ibans = redactIbans(input);
  let count = ibans.count;
  let text = ibans.text;
  text = text.replace(BIC_LABEL, (_m, label: string) => {
    count++;
    return `${label}${REDACTED}`;
  });
  text = text.replace(CARD, (m) => {
    const digits = m.replace(/[ -]/g, '');
    if (digits.length < 13 || digits.length > 19 || !luhn(digits)) return m;
    count++;
    return REDACTED;
  });
  return { text, count };
}
