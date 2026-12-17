// Child process entry: PDF bytes on stdin → one JSON line on stdout (ADR-0014). Started by pdf.ts through
// child.ts with an empty environment, a heap cap and a hard timeout. It holds no secret and touches no file or
// network: pdfjs gets the bytes, never a URL, and every option that could fetch or execute is off.
//
// pdfjs options, checked in node_modules/pdfjs-dist 6.5.438 (types/src/display/api.d.ts and legacy/build/pdf.mjs):
//  - no `url`, `docBaseUrl`, `cMapUrl`, `standardFontDataUrl`, `wasmUrl`: nothing to fetch from;
//  - `useWorkerFetch: false`, `useSystemFonts: false`, `disableFontFace: true` (Node defaults, set explicitly);
//  - `enableXfa: false`; `isOffscreenCanvasSupported` and `isImageDecoderSupported` false; `useWasm: false`;
//  - `stopAtErrors: true`: a broken stream fails instead of being "recovered";
//  - scripting: `enableScripting` exists only in the annotation layer of the viewer, which text extraction never
//    creates; and pdfjs 6 has no `isEvalSupported` and no `new Function`/`eval` path left (apps/web/lib/
//    pdfjs-safety.test.ts asserts the latter for the shipped build).
//
// Output: {"ok":true,"model":TextModel} or {"ok":false,"code":ExtractionErrorCode}. The parent validates it with zod.

import { INTAKE_LIMITS, TEXT_MODEL_LIMITS, type TextModel } from '@durchschlag/core';

import { layoutPage, type PdfTextItem } from './pdf-layout.js';

// pdfjs writes warnings with console.log/warn; stdout carries the result only.
const silent = () => undefined;
console.log = silent;
console.info = silent;
console.warn = silent;
console.debug = silent;

type Output = { ok: true; model: TextModel } | { ok: false; code: string };

/** Writes the one result line and exits once it is flushed (pipe writes can be asynchronous). */
const finish = (value: Output) => {
  process.stdout.write(`${JSON.stringify(value)}\n`, () => process.exit(0));
};

async function readStdin(): Promise<Uint8Array | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > INTAKE_LIMITS.maxUploadBytes) return null;
    chunks.push(chunk);
  }
  // pdfjs rejects a Node Buffer as `data`; a plain Uint8Array copy is accepted.
  return new Uint8Array(Buffer.concat(chunks));
}

async function main(): Promise<Output> {
  const data = await readStdin();
  if (!data) return { ok: false, code: 'pdf_text_failed' };
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
    useWorkerFetch: false,
    useSystemFonts: false,
    disableFontFace: true,
    enableXfa: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    useWasm: false,
    stopAtErrors: true,
  });
  const document = await task.promise;

  const total = document.numPages;
  const pages = Math.min(total, INTAKE_LIMITS.maxPdfPages);
  const items: TextModel['items'][number][] = [];
  let chars = 0;
  let found = false;
  for (let number = 1; number <= pages; number++) {
    const page = await document.getPage(number);
    const [, , , top = 0] = page.view;
    const content = await page.getTextContent();
    const pageItems: PdfTextItem[] = [];
    for (const item of content.items) {
      if (!('str' in item) || item.str.trim() === '') continue;
      found = true;
      chars += item.str.length;
      if (chars > TEXT_MODEL_LIMITS.maxChars) return { ok: false, code: 'text_too_long' };
      const [, , c = 0, d = 0, e = 0, f = 0] = item.transform as number[];
      pageItems.push({
        text: item.str,
        x: e,
        y: Math.max(0, top - f),
        width: item.width,
        height: Math.hypot(c, d) || item.height || 10,
      });
    }
    items.push(...layoutPage(pageItems, number));
    page.cleanup();
  }
  await task.destroy();
  if (!found) return { ok: false, code: 'no_text_layer' };
  return { ok: true, model: { format: 'pdf', pages: total, items } };
}

main().then(finish, () => {
  finish({ ok: false, code: 'pdf_text_failed' });
});
