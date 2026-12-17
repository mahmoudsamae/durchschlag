import { INTAKE_ERROR_CODES } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import de from '../../messages/de.json';
import en from '../../messages/en.json';

// Every rejection code has a plain message in both languages, and no message exists for a code that does not.
describe('intake error messages', () => {
  it.each([
    ['de', de.upload.errors],
    ['en', en.upload.errors],
  ])('%s covers exactly INTAKE_ERROR_CODES', (_locale, errors) => {
    expect(Object.keys(errors).sort()).toEqual([...INTAKE_ERROR_CODES].sort());
    for (const message of Object.values(errors)) expect(message.length).toBeGreaterThan(10);
  });
});
