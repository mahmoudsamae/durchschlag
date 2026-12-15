import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

// Motion that starts by itself and runs longer than 5 s needs a pause control (WCAG 2.2.2), and an endless
// paint animation (background, box-shadow) kept Chromium repainting: the review e2e went from 68 passed in
// 89 s to 20 failed in 347 s. Only loading indicators may loop; everything else stops by itself.

const LOADING_INDICATORS = new Set(['turn', 'spin', 'breathe']);

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? cssFiles(join(dir, e.name))
      : e.name.endsWith('.css')
        ? [join(dir, e.name)]
        : [],
  );
}

const repo = join(import.meta.dirname, '..', '..', '..', '..');
const roots = [
  join(import.meta.dirname, '..'),
  join(import.meta.dirname, '..', '..', '..', '..', 'apps', 'web', 'app'),
];

describe('animations', () => {
  const loops = roots
    .flatMap(cssFiles)
    .flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/animation:\s*([\w-]+)[^;]*\binfinite\b/g)].map(
        ([, name]) => ({ file: relative(repo, file), name: name ?? '' }),
      ),
    );

  it('finds the loading indicators (the scan works)', () => {
    expect(loops.map((l) => l.name).sort()).toEqual(['breathe', 'spin', 'turn']);
  });

  it('loops only loading indicators', () => {
    expect(loops.filter((l) => !LOADING_INDICATORS.has(l.name))).toEqual([]);
  });
});
