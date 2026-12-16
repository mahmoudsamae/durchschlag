import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

// Rules for every CSS animation (ADR-0011):
// - Keyframes change only transform and opacity, which the compositor runs without repainting. Paint
//   animations (background-position, box-shadow) kept Chromium repainting every frame; with parallel e2e
//   browsers the review spec went from 68 passed in 89 s to 20 failed in 347 s.
// - Only loading indicators loop, and each loop pauses while it is off screen (data-inview, useInView).
// - Motion that starts by itself stops within 5 s (WCAG 2.2.2).

const LOADING_INDICATORS = new Set(['turn', 'spin', 'breathe']);
const COMPOSITOR = new Set(['transform', 'opacity', 'translate', 'scale', 'rotate']);

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? cssFiles(join(dir, e.name))
      : e.name.endsWith('.css')
        ? [join(dir, e.name)]
        : [],
  );
}

/** The body of every `@keyframes name { ... }`, braces matched. */
function keyframes(css: string): { name: string; body: string }[] {
  const found: { name: string; body: string }[] = [];
  for (const match of css.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
    let depth = 1;
    let i = match.index + match[0].length;
    const start = i;
    while (depth > 0 && i < css.length) {
      if (css[i] === '{') depth += 1;
      if (css[i] === '}') depth -= 1;
      i += 1;
    }
    found.push({ name: match[1] ?? '', body: css.slice(start, i - 1) });
  }
  return found;
}

const seconds = (value: string): number =>
  value.endsWith('ms') ? Number.parseFloat(value) / 1000 : Number.parseFloat(value);

const repo = join(import.meta.dirname, '..', '..', '..', '..');
const files = [join(import.meta.dirname, '..'), join(repo, 'apps', 'web', 'app')]
  .flatMap(cssFiles)
  .map((file) => ({
    file: relative(repo, file),
    css: readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''),
  }));

const animations = files.flatMap(({ file, css }) =>
  [...css.matchAll(/(?<![\w-])animation:\s*([^;]+);/g)]
    .map(([, value = '']) => value.trim())
    .filter((value) => value !== 'none')
    .map((value) => {
      const [name = '', ...rest] = value.split(/\s+/);
      const times = rest.filter((t) => /^[\d.]+m?s$/.test(t) && !t.startsWith('var'));
      const count = rest.find((t) => /^\d+$/.test(t));
      return {
        file,
        name,
        infinite: rest.includes('infinite'),
        duration: times[0] ? seconds(times[0]) : undefined,
        count: count ? Number(count) : 1,
        pausedOffScreen: /animation-play-state:\s*paused/.test(css),
      };
    }),
);

describe('animations', () => {
  it('finds them (the scan works)', () => {
    expect(animations.map((a) => a.name).sort()).toEqual(
      ['ai-sweep', 'breathe', 'fill-in', 'pulse', 'spin', 'turn'].sort(),
    );
  });

  it('keyframes change only transform and opacity', () => {
    const offenders = files.flatMap(({ file, css }) =>
      keyframes(css).flatMap(({ name, body }) =>
        [...body.matchAll(/([\w-]+)\s*:/g)]
          .map(([, property = '']) => property)
          .filter((property) => !COMPOSITOR.has(property))
          .map((property) => `${file} @keyframes ${name}: ${property}`),
      ),
    );
    expect(offenders).toEqual([]);
  });

  it('loops only loading indicators, and every loop pauses off screen', () => {
    const loops = animations.filter((a) => a.infinite);
    expect(loops.filter((a) => !LOADING_INDICATORS.has(a.name))).toEqual([]);
    expect(loops.filter((a) => !a.pausedOffScreen).map((a) => a.file)).toEqual([]);
  });

  it('stops motion that starts by itself within 5 s (WCAG 2.2.2)', () => {
    const long = animations.filter(
      (a) => !a.infinite && a.duration !== undefined && a.duration * a.count > 5,
    );
    expect(long).toEqual([]);
  });
});
