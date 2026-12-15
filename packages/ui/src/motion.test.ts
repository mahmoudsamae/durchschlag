import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DURATION_MS, EASE } from './motion.js';
import { parseRootTokens } from './styles/contrast.js';

const tokens = parseRootTokens(
  readFileSync(join(import.meta.dirname, 'styles', 'tokens.css'), 'utf8'),
);

describe('motion tokens', () => {
  it.each(Object.entries(DURATION_MS))('--duration-%s matches the CSS token', (name, ms) => {
    expect(tokens.get(`--duration-${name}`)).toBe(`${String(ms)}ms`);
  });

  it.each(Object.entries(EASE))('--ease-%s matches the CSS token', (name, points) => {
    expect(tokens.get(`--ease-${name}`)).toBe(`cubic-bezier(${points.join(', ')})`);
  });
});
