import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expectedOf } from './expected.js';
import { render } from './render.js';
import { SKONTO_SPECS } from './skonto-specs.js';
import { SPECS } from './specs.js';

// Writes eval/fixtures/<id>.<format> and eval/expected/<id>.json from the specs. Deterministic: the same specs give
// the same bytes (no timestamps, no random ids). A test regenerates in memory and compares with the committed files.
// Usage: pnpm --filter @durchschlag/eval generate

// src/ (tests) and dist/ (scripts) both sit directly below eval/.
export const EVAL_ROOT = join(import.meta.dirname, '..');

export function fixturePath(id: string, format: string): string {
  return join(EVAL_ROOT, 'fixtures', `${id}.${format}`);
}
export function expectedPath(id: string): string {
  return join(EVAL_ROOT, 'expected', `${id}.json`);
}

export const expectedJson = (id: string): string => {
  const spec = SPECS.find((s) => s.id === id);
  if (!spec) throw new Error(`unknown fixture ${id}`);
  return `${JSON.stringify(expectedOf(spec), null, 2)}\n`;
};

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  mkdirSync(join(EVAL_ROOT, 'fixtures'), { recursive: true });
  mkdirSync(join(EVAL_ROOT, 'expected'), { recursive: true });
  for (const spec of SPECS) {
    writeFileSync(fixturePath(spec.id, spec.format), render(spec));
    writeFileSync(expectedPath(spec.id), expectedJson(spec.id));
  }
  for (const spec of SKONTO_SPECS) writeFileSync(fixturePath(spec.id, spec.format), render(spec));
  console.log(`wrote ${String(SPECS.length)} fixtures and expected results`);
  console.log(`wrote ${String(SKONTO_SPECS.length)} Skonto fixtures`);
}
