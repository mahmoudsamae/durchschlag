import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DEMOS, demoOf, generate, inputHash, type RenderInput } from './demo-generator';

// The generator in a temporary folder with a fake renderer that, like Gotenberg, never returns the same bytes
// twice. No service is needed.

let root: string;
let calls: number;
const render = (input: RenderInput): Promise<Uint8Array> => {
  calls += 1;
  return Promise.resolve(
    new TextEncoder().encode(`%PDF-fake ${String(calls)} ${inputHash(input)}`),
  );
};

const FILES = [
  'public/demo/manifest.json',
  ...DEMOS.flatMap((d) => [`public/demo/${d.id}.pdf`, `content/demo/${d.id}.json`]),
];
const snapshot = async () =>
  Promise.all(
    FILES.map(async (f) => ({
      f,
      bytes: (await readFile(join(root, f))).toString('base64'),
      mtime: (await stat(join(root, f))).mtimeMs,
    })),
  );

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'demo-gen-'));
  calls = 0;
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('demo generator', () => {
  it('renders every demo the first time', async () => {
    const report = await generate({ root, render });
    expect(report.rendered).toEqual(DEMOS.map((d) => d.id));
    expect(calls).toBe(DEMOS.length);
  });

  it('running it twice changes no file', async () => {
    await generate({ root, render });
    const before = await snapshot();
    const report = await generate({ root, render });
    expect(report).toEqual({ rendered: [], skipped: DEMOS.map((d) => d.id), written: [] });
    expect(calls).toBe(DEMOS.length);
    expect(await snapshot()).toEqual(before);
  });

  it('renders again only the demo whose input changed', async () => {
    await generate({ root, render });
    const first = DEMOS[0];
    if (!first) throw new Error('no demo');
    const changed = DEMOS.map((d) =>
      d.id === first.id ? { ...d, printedTaxOffset: (d.printedTaxOffset ?? 0) + 1 } : d,
    );
    const report = await generate({ root, render, demos: changed });
    expect(report.rendered).toEqual([first.id]);
    expect(report.skipped).toEqual(DEMOS.slice(1).map((d) => d.id));
  });

  it('renders again when a PDF on disk no longer matches the manifest', async () => {
    await generate({ root, render });
    const id = DEMOS[1]?.id ?? '';
    await writeFile(join(root, `public/demo/${id}.pdf`), 'x');
    expect((await generate({ root, render })).rendered).toEqual([id]);
  });

  it('--force renders everything', async () => {
    await generate({ root, render });
    expect((await generate({ root, render, force: true })).rendered).toHaveLength(DEMOS.length);
  });

  it('hashes the HTML and every Gotenberg field, including the pinned dates', () => {
    const first = DEMOS[0];
    if (!first) throw new Error('no demo');
    const { input } = demoOf(first);
    expect(input.fields['stages']).toContain('set-metadata');
    const other = { ...input, fields: { ...input.fields, stages: '[]' } };
    expect(inputHash(other)).not.toBe(inputHash(input));
    expect(inputHash({ ...input, html: `${input.html} ` })).not.toBe(inputHash(input));
  });
});
