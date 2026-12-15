import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

// Defense in depth for the PDF viewer (ADR-0010). CVE-2024-4367 ran attacker JavaScript through PDF.js's
// eval-based font path; the usual mitigation was `isEvalSupported: false`. PDF.js 6 removed that code path and the
// option with it, so setting the option is no longer possible. This test proves the shipped build has no
// eval of any kind, and fails if an upgrade or downgrade brings it back.

const require = createRequire(import.meta.url);
const root = dirname(require.resolve('pdfjs-dist/package.json'));
const read = (file: string): string => readFileSync(join(root, 'build', file), 'utf8');

describe('pdfjs-dist as shipped', () => {
  it('is the pinned version', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
    const web = JSON.parse(
      readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> };
    expect(pkg.version).toBe(web.dependencies['pdfjs-dist']);
  });

  it.each(['pdf.min.mjs', 'pdf.worker.min.mjs'])('%s contains no eval code path', (file) => {
    const code = read(file);
    expect(code).not.toMatch(/\bnew Function\s*\(/);
    expect(code).not.toMatch(/(?<![\w$.])eval\s*\(/);
    expect(code).not.toContain('isEvalSupported');
  });
});
