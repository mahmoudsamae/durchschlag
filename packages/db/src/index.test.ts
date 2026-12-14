import { describe, expect, it } from 'vitest';

import { PACKAGE_NAME } from './index.js';

describe('@durchschlag/db', () => {
  it('exposes its package name', () => {
    expect(PACKAGE_NAME).toBe('@durchschlag/db');
  });
});
