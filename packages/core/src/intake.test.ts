import { describe, expect, it } from 'vitest';

import { INTAKE_ERROR_CODES, INTAKE_LIMITS, INTAKE_MIME, isIntakeErrorCode } from './intake.js';

describe('intake contract', () => {
  it('codes are unique, short and safe to store as a job error', () => {
    expect(new Set(INTAKE_ERROR_CODES).size).toBe(INTAKE_ERROR_CODES.length);
    for (const code of INTAKE_ERROR_CODES) expect(code).toMatch(/^[a-z][a-z0-9_]{2,39}$/);
  });

  it('recognises its own codes only', () => {
    expect(isIntakeErrorCode('zip_bomb')).toBe(true);
    expect(isIntakeErrorCode('lease_lost')).toBe(false);
    expect(isIntakeErrorCode(42)).toBe(false);
  });

  it('caps uploads at 10 MB and allows exactly PDF, DOCX and XLSX', () => {
    expect(INTAKE_LIMITS.maxUploadBytes).toBe(10 * 1024 * 1024);
    expect(Object.keys(INTAKE_MIME).sort()).toEqual(['docx', 'pdf', 'xlsx']);
  });
});
