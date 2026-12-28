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

// The third entry names pages that are out of scope: the review screen's printed-totals box is a layout
// table of its own and is not part of the list, dashboard and settings pages this rule protects.
const RAW: ReadonlyArray<readonly [string, RegExp, RegExp?]> = [
  ['a raw <select> (use Select)', /<select[\s>]/],
  ['<input type="date"> (use DateInput)', /type=["']date["']/],
  ['<input type="checkbox"> (use Checkbox)', /type=["']checkbox["']/],
  ['a raw <table> (use Table)', /<table[\s>]/, /^components\/review\//],
];

describe('apps/web/app uses the design system components', () => {
  const files = sources(ROOT);

  it('finds the page sources', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  for (const [what, pattern, outOfScope] of RAW) {
    it(`has no ${what}`, () => {
      const offenders = files
        .map((file) => ({ file, name: file.slice(ROOT.length + 1).replaceAll('\\', '/') }))
        .filter(({ name }) => !outOfScope?.test(name))
        .filter(({ file }) => pattern.test(readFileSync(file, 'utf8')))
        .map(({ name }) => name);
      expect(offenders).toEqual([]);
    });
  }
});
