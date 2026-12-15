// Regenerates the review demo (see scripts/demo-generator.ts). Renders only demos whose input changed.
//   pnpm --filter @durchschlag/web demo:build            needs Gotenberg only if something must be rendered
//   pnpm --filter @durchschlag/web demo:build -- --force  renders every demo again
// Node 24 runs this file with its built-in type stripping. Fictitious data only (AGENTS.md rule 1).
import { join } from 'node:path';

import { generate, type RenderInput } from './demo-generator.ts';

const GOTENBERG = process.env['GOTENBERG_URL'] ?? 'http://127.0.0.1:3000';

async function render(input: RenderInput): Promise<Uint8Array> {
  const form = new FormData();
  form.append('files', new Blob([input.html], { type: 'text/html' }), 'index.html');
  for (const [k, v] of Object.entries(input.fields)) form.append(k, v);
  // Retry 429 and 5xx with exponential backoff (AGENTS.md rule 9).
  for (let attempt = 0; ; attempt += 1) {
    const res = await fetch(`${GOTENBERG}/forms/chromium/convert/html`, {
      method: 'POST',
      body: form,
    });
    if (res.ok) return new Uint8Array(await res.arrayBuffer());
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      continue;
    }
    throw new Error(`Gotenberg answered ${String(res.status)}`);
  }
}

const report = await generate({
  root: join(import.meta.dirname, '..'),
  force: process.argv.includes('--force'),
  render,
});
console.log(
  `rendered: ${report.rendered.join(', ') || '-'}; unchanged: ${report.skipped.join(', ') || '-'}; ` +
    `files written: ${report.written.join(', ') || 'none'}`,
);
