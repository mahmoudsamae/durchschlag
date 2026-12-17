import { type ExtractionResult, parsePrice, parseQuantity } from '@durchschlag/core';

// Field-level comparison of an extraction with the expected result (ADR-0014).
//
// Every expected or extracted field is one of:
//   correct   extracted and equal to the expected value
//   wrong     extracted, but a different value             ← the dangerous one: it may slip through review
//   missing   expected, not extracted                      ← goes to the person, costs time, not correctness
//   spurious  extracted, but nothing was expected there    ← counted as wrong for precision
// A wrong value is reported twice: `wrongFlagged` (confidence below the review threshold, so the screen marks it)
// and `wrongUnflagged` (looked certain). The gate treats wrongUnflagged as the worst outcome.
//
//   precision = correct / (correct + wrong + spurious)       how often an extracted value is right
//   recall    = correct / expected                           how much of the document was filled

export const REVIEW_THRESHOLD = 0.8;

export interface Counts {
  expected: number;
  extracted: number;
  correct: number;
  wrong: number;
  wrongFlagged: number;
  wrongUnflagged: number;
  missing: number;
  spurious: number;
}

export const emptyCounts = (): Counts => ({
  expected: 0,
  extracted: 0,
  correct: 0,
  wrong: 0,
  wrongFlagged: 0,
  wrongUnflagged: 0,
  missing: 0,
  spurious: 0,
});

export function addCounts(a: Counts, b: Counts): Counts {
  const out = emptyCounts();
  for (const k of Object.keys(out) as Array<keyof Counts>) out[k] = a[k] + b[k];
  return out;
}

export const precision = (c: Counts) => {
  const denominator = c.correct + c.wrong + c.spurious;
  return denominator === 0 ? 1 : c.correct / denominator;
};
export const recall = (c: Counts) => (c.expected === 0 ? 1 : c.correct / c.expected);

type Flat = Map<string, { value: string; confidence: number }>;

/** `lines[0].quantity` → its value, for every field present. */
export function flatten(result: ExtractionResult): Flat {
  const out: Flat = new Map();
  const walk = (value: unknown, path: string) => {
    if (Array.isArray(value)) {
      value.forEach((v, i) => {
        walk(v, `${path}[${String(i)}]`);
      });
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    const rec = value as Record<string, unknown>;
    if (typeof rec['value'] === 'string' && typeof rec['confidence'] === 'number') {
      out.set(path, { value: rec['value'], confidence: rec['confidence'] });
      return;
    }
    for (const [k, v] of Object.entries(rec)) walk(v, path === '' ? k : `${path}.${k}`);
  };
  walk(result, '');
  return out;
}

const NUMERIC = /\.(quantity|unitPrice|amount|vatRate)$/;

/** Equal as values: numbers by their exact decimal value, text ignoring case and white space. */
export function sameValue(path: string, a: string, b: string): boolean {
  if (NUMERIC.test(path)) {
    const x = parseQuantity(a);
    const y = parseQuantity(b);
    if (x.ok && y.ok) return x.value === y.value;
    const p = parsePrice(a);
    const q = parsePrice(b);
    return p.ok && q.ok && p.value === q.value;
  }
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  return norm(a) === norm(b);
}

export interface FieldOutcome {
  readonly path: string;
  readonly outcome: 'correct' | 'wrong' | 'missing' | 'spurious';
  readonly confidence?: number;
}

export function compare(expected: ExtractionResult, actual: ExtractionResult): { counts: Counts; fields: FieldOutcome[] } {
  const want = flatten(expected);
  const got = flatten(actual);
  const counts = emptyCounts();
  const fields: FieldOutcome[] = [];
  counts.expected = want.size;
  counts.extracted = got.size;
  for (const [path, w] of want) {
    const g = got.get(path);
    if (!g) {
      counts.missing++;
      fields.push({ path, outcome: 'missing' });
    } else if (sameValue(path, w.value, g.value)) {
      counts.correct++;
      fields.push({ path, outcome: 'correct', confidence: g.confidence });
    } else {
      counts.wrong++;
      if (g.confidence < REVIEW_THRESHOLD) counts.wrongFlagged++;
      else counts.wrongUnflagged++;
      fields.push({ path, outcome: 'wrong', confidence: g.confidence });
    }
  }
  for (const [path, g] of got) {
    if (want.has(path)) continue;
    counts.spurious++;
    if (g.confidence < REVIEW_THRESHOLD) counts.wrongFlagged++;
    else counts.wrongUnflagged++;
    fields.push({ path, outcome: 'spurious', confidence: g.confidence });
  }
  return { counts, fields };
}
