import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Root `.env` of the repository. src/ and dist/ sit at the same depth, so the path works from both. */
const ROOT_ENV = fileURLToPath(new URL('../../../.env', import.meta.url));

/** Loads the root .env when it exists (local runs). In CI the variables come from the workflow instead. */
export function loadRootEnv(): void {
  if (existsSync(ROOT_ENV)) process.loadEnvFile(ROOT_ENV);
}
