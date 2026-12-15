// Copies the PDF.js worker into public/ before `next build` and `next dev`, so it is served from our own origin
// (/pdfjs/pdf.worker.min.mjs) and never from a CDN (ADR-0010). The copy is gitignored; the source of truth is the
// pinned pdfjs-dist package.
import { copyFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const source = join(
  dirname(require.resolve('pdfjs-dist/package.json')),
  'build',
  'pdf.worker.min.mjs',
);
const target = join(import.meta.dirname, '..', 'public', 'pdfjs', 'pdf.worker.min.mjs');
await mkdir(dirname(target), { recursive: true });
await copyFile(source, target);
console.log(`copied PDF.js worker to ${target}`);
