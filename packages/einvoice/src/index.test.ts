import { describe, expect, it } from 'vitest';

import { PACKAGE_NAME } from './index.js';

describe('@durchschlag/einvoice', () => {
  it('exposes its package name', () => {
    expect(PACKAGE_NAME).toBe('@durchschlag/einvoice');
  });
});
