import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { type PromptSpec, promptSpec } from '../llm/prompt.js';

// The prompt is a versioned file (packages/ai/prompts/<version>.md), read once at start. Its sha256 is stored with every
// call, so a prompt edit that kept its version name is visible in the table. From `dist/node` and from `src/node` the
// prompts folder is the same distance away.

export const CURRENT_PROMPT = 'extract-v1';

const FOLDER = join(import.meta.dirname, '..', '..', 'prompts');

export function loadPrompt(version: string = CURRENT_PROMPT): PromptSpec {
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(version))
    throw new Error('prompt version has an invalid name');
  return promptSpec(version, readFileSync(join(FOLDER, `${version}.md`), 'utf8'));
}
