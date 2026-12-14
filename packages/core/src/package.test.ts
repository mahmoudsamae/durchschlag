import { describe, expect, it } from 'vitest';

import pkg from '../package.json' with { type: 'json' };

// Item 8 of prompt 03: a single export surface, nothing else importable. `src/index.ts` is built to
// `dist/index.js`, and package.json "exports" maps ONLY "." to it. Node refuses every other path
// (for example `@durchschlag/core/dist/money.js`) with ERR_PACKAGE_PATH_NOT_EXPORTED.

describe('package surface: src/index.ts is the only entry point', () => {
  it('maps exactly one subpath, ".", to the built index', () => {
    expect(pkg.exports).toEqual({
      '.': { types: './dist/index.d.ts', default: './dist/index.js' },
    });
  });

  it('has no legacy entry fields that could bypass "exports"', () => {
    for (const field of ['main', 'module', 'browser', 'bin', 'typesVersions']) {
      expect(pkg, field).not.toHaveProperty(field);
    }
  });

  it('is private: it is consumed inside the workspace only', () => {
    expect(pkg.private).toBe(true);
  });

  it('has zod as its only runtime dependency (ADR-0007)', () => {
    expect(Object.keys(pkg.dependencies)).toEqual(['zod']);
  });

  it('runs its tests with the coverage gate, so CI enforces it', () => {
    expect(pkg.scripts.test).toContain('--coverage');
  });
});
