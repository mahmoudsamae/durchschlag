import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

// Design consistency (ADR-0011): pages use the components of @durchschlag/ui. A raw <select>, a native date
// picker (its format follows the browser, not the page) or a hand-made <table> would bring the old look back.

const ROOT = import.meta.dirname;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sources(path);
    return /\.(tsx|ts)$/.test(entry.name) && !entry.name.includes('.test.') ? [path] : [];
  });
}

const RAW: ReadonlyArray<readonly [string, RegExp]> = [
  ['a raw <select> (use Select)', /<select[\s>]/],
  ['<input type="date"> (use DateInput)', /type=["']date["']/],
  ['<input type="checkbox"> (use Checkbox)', /type=["']checkbox["']/],
];

describe('apps/web/app uses the design system components', () => {
  const files = sources(ROOT);

  it('finds the page sources', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  for (const [what, pattern] of RAW) {
    it(`has no ${what}`, () => {
      const offenders = files
        .filter((file) => pattern.test(readFileSync(file, 'utf8')))
        .map((file) => file.slice(ROOT.length + 1));
      expect(offenders).toEqual([]);
    });
  }
});
