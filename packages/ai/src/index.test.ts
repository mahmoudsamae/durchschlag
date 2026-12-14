import { describe, expect, it } from 'vitest';

import { PACKAGE_NAME } from './index.js';

describe('@durchschlag/ai', () => {
  it('exposes its package name', () => {
    expect(PACKAGE_NAME).toBe('@durchschlag/ai');
  });
});
