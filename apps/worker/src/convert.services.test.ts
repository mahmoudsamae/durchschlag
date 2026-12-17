import { INTAKE_LIMITS, INTAKE_MIME } from '@durchschlag/core';
import { afterAll, describe, expect, it } from 'vitest';

import { prepareReviewPdf } from './convert.js';
import { JobError } from './handlers.js';
import { sampleDocx, samplePdf, sampleXlsx } from './test-support-office.js';

// The convert step against the REAL Gotenberg of compose.yaml (LibreOffice route and PDF info). Needs the stack:
// `wsl docker compose --profile dev up -d --wait gotenberg gotenberg-port`. Runs in the services CI workflow.
// Prints the measured durations (docs/evidence.md: lease and poll defaults).
const gotenberg = { baseUrl: process.env['GOTENBERG_URL'] ?? 'http://127.0.0.1:3000' };
const RUNS = Number(process.env['CONVERT_RUNS'] ?? '3');
const timings: Record<string, number[]> = {};

afterAll(() => {
  const rows = Object.entries(timings).map(([kind, ms]) => {
    const sorted = [...ms].sort((a, b) => a - b);
    const pick = (q: number) =>
      sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
    return `${kind}: n=${String(ms.length)} median=${String(pick(0.5))} ms p95=${String(pick(0.95))} ms max=${String(sorted.at(-1) ?? 0)} ms`;
  });
  console.log(`convert durations (prepareReviewPdf, real Gotenberg)\n${rows.join('\n')}`);
});

async function timed(kind: string, bytes: Uint8Array, mime: string) {
  const started = performance.now();
  const result = await prepareReviewPdf(bytes, mime, gotenberg);
  (timings[kind] ??= []).push(Math.round(performance.now() - started));
  return result;
}

describe('convert with the real Gotenberg', () => {
  it.each([
    ['docx', sampleDocx(), INTAKE_MIME.docx],
    ['xlsx', sampleXlsx(), INTAKE_MIME.xlsx],
    ['pdf', samplePdf(2), INTAKE_MIME.pdf],
  ])(
    '%s becomes a review PDF with its page count',
    async (kind, bytes, mime) => {
      for (let i = 0; i < RUNS; i++) {
        const r = await timed(kind, bytes, mime);
        expect(Buffer.from(r.pdf.subarray(0, 5)).toString('latin1')).toBe('%PDF-');
        expect(r.pages).toBe(kind === 'pdf' ? 2 : 1);
        expect(r.converted).toBe(kind !== 'pdf');
      }
    },
    300_000,
  );

  it('more pages than the limit: pdf_too_many_pages', async () => {
    const error = await prepareReviewPdf(
      samplePdf(INTAKE_LIMITS.maxPdfPages + 1),
      INTAKE_MIME.pdf,
      gotenberg,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(JobError);
    expect((error as JobError).code).toBe('pdf_too_many_pages');
  }, 60_000);

  it('a file LibreOffice cannot read: convert_failed, not retried', async () => {
    const error = await prepareReviewPdf(
      Buffer.from('PK\u0003\u0004 not really a document'),
      INTAKE_MIME.docx,
      gotenberg,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(JobError);
    expect((error as JobError).code).toBe('convert_failed');
    expect((error as JobError).retryable).toBe(false);
  }, 120_000);
});
