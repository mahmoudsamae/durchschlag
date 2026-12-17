import { describe, expect, it } from 'vitest';

import {
  EXTRACTION_ERROR_CODES,
  ExtractionProvenanceSchema,
  EMPTY_PRINTED_TOTALS,
  isExtractionErrorCode,
  TEXT_MODEL_LIMITS,
  textModelLimitCode,
  TextModelSchema,
} from './text-model.js';

const block = (text: string) => ({ kind: 'block' as const, text });
const table = (rows: number, cols: number, text = 'x') => ({
  kind: 'table' as const,
  rows: Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ text }))),
});

describe('text model contract', () => {
  it('codes are unique, short and safe to store', () => {
    expect(new Set(EXTRACTION_ERROR_CODES).size).toBe(EXTRACTION_ERROR_CODES.length);
    for (const code of EXTRACTION_ERROR_CODES) expect(code).toMatch(/^[a-z][a-z0-9_]{2,39}$/);
    expect(isExtractionErrorCode('no_text_layer')).toBe(true);
    expect(isExtractionErrorCode('zip_bomb')).toBe(false);
  });

  it('accepts a small model with positions and cell addresses', () => {
    const model = {
      format: 'xlsx',
      pages: 1,
      items: [
        block('Rechnung'),
        {
          kind: 'table',
          page: 1,
          rows: [
            [
              { text: 'Menge', address: 'A1' },
              { text: '2', address: 'B1' },
            ],
          ],
        },
      ],
    };
    expect(TextModelSchema.safeParse(model).success).toBe(true);
  });

  it('rejects unknown keys (strict), bad addresses and negative coordinates', () => {
    expect(TextModelSchema.safeParse({ format: 'pdf', items: [], extra: 1 }).success).toBe(false);
    const bad = (cell: object) =>
      TextModelSchema.safeParse({
        format: 'xlsx',
        items: [{ kind: 'table', rows: [[{ text: 'a', ...cell }]] }],
      }).success;
    expect(bad({ address: 'a1' })).toBe(false);
    expect(bad({ address: 'A0' })).toBe(false);
    expect(bad({ x: -1 })).toBe(false);
    expect(bad({ address: 'AB12' })).toBe(true);
  });

  it('gives each limit its own code', () => {
    const blocks = Array.from({ length: TEXT_MODEL_LIMITS.maxBlocks + 1 }, () => block('a'));
    expect(textModelLimitCode({ items: blocks })).toBe('too_many_blocks');
    const tables = Array.from({ length: TEXT_MODEL_LIMITS.maxTables + 1 }, () => table(1, 1));
    expect(textModelLimitCode({ items: tables })).toBe('too_many_tables');
    expect(textModelLimitCode({ items: [table(TEXT_MODEL_LIMITS.maxCells / 10 + 1, 10)] })).toBe(
      'too_many_cells',
    );
    const long = 'a'.repeat(TEXT_MODEL_LIMITS.maxItemChars);
    const chars = Array.from({ length: TEXT_MODEL_LIMITS.maxChars / long.length + 1 }, () =>
      block(long),
    );
    expect(textModelLimitCode({ items: chars })).toBe('text_too_long');
    expect(textModelLimitCode({ items: [block('ok'), table(3, 3)] })).toBeNull();
  });

  it('the schema enforces the limits too, so a reader cannot skip them', () => {
    const blocks = Array.from({ length: TEXT_MODEL_LIMITS.maxBlocks }, () => block('a'.repeat(50)));
    expect(TextModelSchema.safeParse({ format: 'docx', items: blocks }).success).toBe(false); // 250 000 chars
  });

  it('provenance has no place for a value: unknown keys are rejected', () => {
    const base = {
      tier: 'rules',
      fields: { issueDate: { source: 'rule', reasons: ['label_and_format'] } },
      printed: EMPTY_PRINTED_TOTALS,
      fingerprint: null,
      code: null,
    };
    expect(ExtractionProvenanceSchema.safeParse(base).success).toBe(true);
    expect(
      ExtractionProvenanceSchema.safeParse({ ...base, iban: 'DE89370400440532013000' }).success,
    ).toBe(false);
    expect(
      ExtractionProvenanceSchema.safeParse({
        ...base,
        fields: { issueDate: { source: 'rule', reasons: [], value: '2026-12-14' } },
      }).success,
    ).toBe(false);
    expect(
      ExtractionProvenanceSchema.safeParse({
        ...base,
        fields: { 'lines[1].unitPrice': base.fields.issueDate },
      }).success,
    ).toBe(true);
    expect(
      ExtractionProvenanceSchema.safeParse({
        ...base,
        fields: { '__proto__.x': base.fields.issueDate },
      }).success,
    ).toBe(false);
  });
});
