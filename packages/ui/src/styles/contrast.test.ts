import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { CONTRAST_PAIRS, DECORATIVE_BACKGROUNDS, PATTERN_SURFACES } from './contrast-pairs.js';
import { contrastRatio, parseBlocks, parseHex, parseRootTokens, resolveColor } from './contrast.js';

const srcDir = join(import.meta.dirname, '..');
const tokens = parseRootTokens(readFileSync(join(import.meta.dirname, 'tokens.css'), 'utf8'));
const MIN = { text: 4.5, ui: 3 } as const;

function moduleCssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? moduleCssFiles(join(dir, e.name))
      : e.name.endsWith('.module.css')
        ? [join(dir, e.name)]
        : [],
  );
}

describe('WCAG contrast math', () => {
  it('matches known reference ratios', () => {
    expect(contrastRatio(parseHex('#000000'), parseHex('#ffffff'))).toBeCloseTo(21, 5);
    expect(contrastRatio(parseHex('#777777'), parseHex('#ffffff'))).toBeCloseTo(4.48, 2);
  });
});

describe('token contrast (WCAG 2.1 AA)', () => {
  const rows = CONTRAST_PAIRS.flatMap((pair) =>
    pair.schemes.map((scheme) => {
      const fg = parseHex(resolveColor(tokens, pair.fg, scheme));
      const bg = parseHex(resolveColor(tokens, pair.bg, scheme));
      const plain = contrastRatio(fg, bg);
      const pattern = PATTERN_SURFACES.get(pair.bg);
      const onPattern =
        pattern === undefined
          ? plain
          : contrastRatio(fg, parseHex(resolveColor(tokens, pattern, scheme)));
      return { ...pair, scheme, ratio: Math.min(plain, onPattern), min: MIN[pair.kind] };
    }),
  );

  it.each(rows)('$fg on $bg ($scheme, $kind)', ({ ratio, min }) => {
    expect(ratio).toBeGreaterThanOrEqual(min);
  });

  it('prints the contrast table for docs/design.md', () => {
    const table = rows
      .map(
        (r) =>
          `| \`${r.fg}\` on \`${r.bg}\` | ${r.scheme} | ${r.ratio.toFixed(2)} | ${String(r.min)} |`,
      )
      .join('\n');
    if (process.env['PRINT_CONTRAST'] === '1') console.log(table);
    expect(rows.length).toBeGreaterThan(30);
  });

  it('re-declares every theme-dependent token on the invoice paper, so it stays light in dark mode', () => {
    const blocks = parseBlocks(readFileSync(join(import.meta.dirname, 'tokens.css'), 'utf8'));
    const themed = blocks.flatMap(({ selector, declarations }) =>
      [...declarations]
        .filter(([, value]) => value.includes('light-dark('))
        .map(([name]) => ({ name, selector })),
    );
    expect(themed.length).toBeGreaterThan(10);
    for (const { name, selector } of themed) {
      expect(selector.replace(/\s+/g, ' '), name).toBe(":root, [data-surface='sheet']");
    }
  });

  it.each(['light', 'dark'] as const)('keeps the dot grid quiet (%s)', (scheme) => {
    const ground = parseHex(resolveColor(tokens, '--surface-page', scheme));
    const dot = parseHex(resolveColor(tokens, '--pattern-dot', scheme));
    expect(contrastRatio(ground, dot)).toBeLessThan(1.25);
  });

  it('never uses lime as text on a light ground', () => {
    const lime = resolveColor(tokens, '--accent', 'light');
    const lightBackgrounds = [
      '--surface-page',
      '--surface-raised',
      '--surface-sunken',
      '--surface-sheet',
    ];
    const offenders = CONTRAST_PAIRS.filter(
      (p) =>
        p.kind === 'text' &&
        p.schemes.includes('light') &&
        lightBackgrounds.includes(p.bg) &&
        resolveColor(tokens, p.fg, 'light') === lime,
    );
    expect(offenders).toEqual([]);
  });
});

describe('component styles use tokens only', () => {
  const files = moduleCssFiles(srcDir);
  const fgTokens = new Set(CONTRAST_PAIRS.map((p) => p.fg));
  const bgTokens = new Set([...CONTRAST_PAIRS.map((p) => p.bg), ...DECORATIVE_BACKGROUNDS]);

  it('finds the component stylesheets', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it.each(files.map((f) => [f.slice(srcDir.length + 1), f]))(
    '%s has no literal colors',
    (_name, file) => {
      const css = readFileSync(file, 'utf8');
      expect(css).not.toMatch(
        /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|(?<![\w-])(white|black)(?![\w-])/i,
      );
    },
  );

  it.each(files.map((f) => [f.slice(srcDir.length + 1), f]))(
    '%s paints text only with checked token pairs',
    (_name, file) => {
      const css = readFileSync(file, 'utf8');
      for (const [, token] of css.matchAll(/(?:^|[\s;{])color:\s*var\((--[\w-]+)\)/g)) {
        expect(fgTokens, `${String(token)} is not in CONTRAST_PAIRS as a foreground`).toContain(
          token,
        );
      }
      for (const [, token] of css.matchAll(/background(?:-color)?:\s*var\((--[\w-]+)\)/g)) {
        expect(bgTokens, `${String(token)} is not in CONTRAST_PAIRS as a background`).toContain(
          token,
        );
      }
    },
  );
});
