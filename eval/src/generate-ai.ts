import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { aiExpectedOf, AI_SPECS } from './ai-specs.js';
import { renderAi } from './ai-render.js';
import { RECORDINGS_PATH, recordingsJson } from './ai-recordings.js';
import { expectedPath, fixturePath } from './generate.js';

// Writes the AI fixtures (eval/fixtures/ai-*.docx), their expected results and the hand-written model recordings
// (eval/recordings/ai-recordings.json). Deterministic. A test regenerates everything in memory and compares the bytes.
// Usage: pnpm --filter @durchschlag/eval generate

export const aiExpectedJson = (id: string): string => {
  const a = AI_SPECS.find((s) => s.spec.id === id);
  if (!a) throw new Error(`unknown fixture ${id}`);
  return `${JSON.stringify(aiExpectedOf(a.spec), null, 2)}\n`;
};

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  mkdirSync(dirname(RECORDINGS_PATH), { recursive: true });
  for (const a of AI_SPECS) {
    writeFileSync(fixturePath(a.spec.id, 'docx'), renderAi(a));
    writeFileSync(expectedPath(a.spec.id), aiExpectedJson(a.spec.id));
  }
  // The recordings are keyed by what the pipeline sends, which comes from the files just written.
  writeFileSync(RECORDINGS_PATH, await recordingsJson());
  console.log(`wrote ${String(AI_SPECS.length)} AI fixtures, expected results and recordings`);
}
