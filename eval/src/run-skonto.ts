import { readFileSync } from 'node:fs';

import { extractDeterministic } from '@durchschlag/ai';
import { readTextModel } from '@durchschlag/worker';
import { INTAKE_MIME } from '@durchschlag/core';

import { fixturePath } from './generate.js';
import { SKONTO_SPECS } from './skonto-specs.js';
import { SPECS } from './specs.js';

// Gate of the Skonto suggestion (ADR-0021): no wrong hint at all, and none where the document states none. The
// documents of the extraction eval carry no Skonto wording, so they count as silent cases too.

export interface SkontoReport {
  readonly expected: number;
  readonly found: number;
  readonly wrong: readonly string[];
}

export async function runSkontoEval(): Promise<SkontoReport> {
  const cases = [
    ...SKONTO_SPECS,
    ...SPECS.filter((s) => s.layout !== 'image').map((s) => ({ ...s, hint: [] })),
  ];
  let expected = 0;
  let found = 0;
  const wrong: string[] = [];
  for (const spec of cases) {
    const read = await readTextModel(
      readFileSync(fixturePath(spec.id, spec.format)),
      INTAKE_MIME[spec.format],
    );
    if (!read.ok) throw new Error(`${spec.id}: ${read.code}`);
    const hint = extractDeterministic(read.model).provenance.skontoHint ?? [];
    if (spec.hint.length > 0) expected += 1;
    if (hint.length === 0) continue;
    if (JSON.stringify(hint) === JSON.stringify(spec.hint)) found += 1;
    else wrong.push(spec.id);
  }
  return { expected, found, wrong };
}

export const checkSkontoReport = (r: SkontoReport): string[] => [
  ...r.wrong.map((id) => `wrong Skonto hint: ${id}`),
  ...(r.found < r.expected
    ? [`Skonto found on ${String(r.found)} of ${String(r.expected)} documents`]
    : []),
];

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const report = await runSkontoEval();
  const failures = checkSkontoReport(report);
  console.log(
    `Skonto hint: ${String(report.found)} of ${String(report.expected)} found, ${String(report.wrong.length)} wrong, ${String(SKONTO_SPECS.length)} dedicated fixtures`,
  );
  if (failures.length > 0) {
    console.error(`Skonto eval failed:\n- ${failures.join('\n- ')}`);
    process.exitCode = 1;
  } else console.log('Skonto eval: passed');
}
