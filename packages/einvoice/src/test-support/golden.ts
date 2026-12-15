// Golden files: byte-compared. They are rewritten only with UPDATE_GOLDEN=1, never as a side effect of a test run.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const GOLDEN_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'golden');
export const UPDATE_GOLDEN = process.env.UPDATE_GOLDEN === '1';

export const goldenPath = (file: string): string => join(GOLDEN_DIR, file);

/** Returns the golden bytes; with UPDATE_GOLDEN=1 writes `actual` first. A missing file is an error otherwise. */
export function golden(file: string, actual: string): string {
  const path = goldenPath(file);
  if (UPDATE_GOLDEN) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, actual, 'utf8');
  }
  if (!existsSync(path)) {
    throw new Error(
      `golden file ${file} is missing; create it with UPDATE_GOLDEN=1 and review the diff`,
    );
  }
  return readFileSync(path, 'utf8');
}

export const readGolden = (file: string): string => readFileSync(goldenPath(file), 'utf8');
