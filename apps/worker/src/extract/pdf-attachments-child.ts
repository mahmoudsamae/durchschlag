// Child process entry: PDF bytes on stdin → one JSON line on stdout with the embedded invoice XML (ADR-0021).
// Same isolation as pdf-child.ts (ADR-0014): empty environment, heap cap, hard timeout, no file, no network.
//
// Which attachment is the invoice: exactly one with a standard name of ZUGFeRD / Factur-X or XRechnung. Two of
// those are refused as ambiguous; XML under another name is never guessed to be the invoice. pdfjs lists the
// attachments of the /Names /EmbeddedFiles tree only, so a file referenced only through /AF is not found.
//
// Memory: pdfjs inflates an attachment into ArrayBuffers, which the V8 heap cap does not cover, and it does so
// synchronously. A second thread therefore watches the memory of the whole process and kills it: a small PDF
// cannot inflate into gigabytes.

import { Worker } from 'node:worker_threads';

import { INCOMING_MAX_XML_BYTES, INTAKE_LIMITS } from '@durchschlag/core';

export const STANDARD_ATTACHMENT_NAMES: readonly string[] = [
  'factur-x.xml',
  'zugferd-invoice.xml',
  'xrechnung.xml',
];

const MAX_RSS_BYTES = 640 * 1024 * 1024;

const silent = () => undefined;
console.log = silent;
console.info = silent;
console.warn = silent;
console.debug = silent;

new Worker(
  `setInterval(() => {
     if (process.memoryUsage.rss() > ${String(MAX_RSS_BYTES)}) process.kill(process.pid, 'SIGKILL');
   }, 20);`,
  { eval: true },
).unref();

type Output =
  { ok: true; name: string; xml: string; otherXml: number } | { ok: false; code: string };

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
  return new Uint8Array(Buffer.concat(chunks));
}

async function main(): Promise<Output> {
  const data = await readStdin();
  if (!data) return { ok: false, code: 'pdf_unreadable' };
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
  const listed = [...((await document.getAttachments()) ?? new Map())] as [
    string,
    { filename?: string },
  ][];
  const xml = listed
    .map(([id, file]) => ({ id, name: (file.filename || id).split('/').pop() ?? '' }))
    .filter((file) => file.name.toLowerCase().endsWith('.xml'));
  const standard = xml.filter((f) => STANDARD_ATTACHMENT_NAMES.includes(f.name.toLowerCase()));
  const [invoice, second] = standard;
  if (second) return { ok: false, code: 'pdf_two_invoices' };
  if (!invoice) return { ok: false, code: xml.length > 0 ? 'pdf_attachment_name' : 'pdf_no_xml' };

  const content = (await document.getAttachmentContent(invoice.id));
  if (!content || content.byteLength === 0) return { ok: false, code: 'pdf_unreadable' };
  if (content.byteLength > INCOMING_MAX_XML_BYTES) {
    return { ok: false, code: 'attachment_too_large' };
  }
  return {
    ok: true,
    name: invoice.name.toLowerCase(),
    xml: Buffer.from(content).toString('base64'),
    otherXml: xml.length - 1,
  };
}

main().then(finish, (error: unknown) => {
  const name = error instanceof Error ? error.name : '';
  finish({ ok: false, code: name === 'PasswordException' ? 'pdf_encrypted' : 'pdf_unreadable' });
});
