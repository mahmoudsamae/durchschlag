// Spike 01: typed invoice → CII XML → PDF/A-3b → ZUGFeRD → validation, with timings.
// Prerequisite: `wsl docker compose up -d` in this folder (see README.md).
import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { FormatFactoryService, InvoiceService } from '@e-invoice-eu/core';
import { cents, computeTotals, fixture, type InvoiceData, type Totals } from './fixture.ts';
import { renderHtml } from './html.ts';
import { toLibraryInput } from './mapping.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out');
const SAMPLES = join(ROOT, 'samples');
const GOTENBERG = 'http://127.0.0.1:3000';
const KOSIT = 'http://127.0.0.1:8081';
const RUNS = 5;

const run = promisify(execFile);
const quietLogger = { log() {}, warn() {}, error: console.error };
const invoiceService = new InvoiceService(quietLogger);

// Library format identifiers (from FormatFactoryService.listFormatServices()).
const FORMATS = { en16931: 'CII', xrechnung: 'XRECHNUNG-CII', facturX: 'Factur-X-EN16931' } as const;
const formatInfo = Object.fromEntries(new FormatFactoryService().listFormatServices().map((f) => [f.name, f]));
const customizationId = (format: string) => {
  const info = formatInfo[format];
  if (!info) throw new Error(`unknown library format ${format}`);
  return info.customizationID;
};

// ---------- helpers ----------

async function timed<T>(timings: Record<string, number>, step: string, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    timings[step] = Math.round(performance.now() - t0);
  }
}

/** Runs a command in the java-tools container; /work is ./out on the host. */
async function inJavaTools(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const r = await run('wsl', ['docker', 'compose', 'exec', '-T', '-w', '/work', 'java-tools', ...args], {
      cwd: ROOT,
      maxBuffer: 64 * 1024 * 1024,
    });
    return { code: 0, stdout: r.stdout, stderr: r.stderr };
  } catch (e) {
    const err = e as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof err.code === 'number' ? err.code : -1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

const containerPath = (hostPath: string) => '/work/' + hostPath.slice(OUT.length + 1).replaceAll('\\', '/');

interface Finding {
  id: string;
  level: string;
  text: string;
}

interface KositResult {
  http: number;
  accepted: boolean;
  scenario: string;
  findings: Finding[];
}

async function kositValidate(xml: string, name: string, reportPath: string): Promise<KositResult> {
  const res = await fetch(`${KOSIT}/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/xml' }, body: xml });
  const report = await res.text();
  writeFileSync(reportPath, report);
  const scenario = /<rep:scenarioMatched>[\s\S]*?<s:name>([^<]+)<\/s:name>/.exec(report)?.[1] ?? 'NO SCENARIO MATCHED';
  const findings: Finding[] = [];
  for (const m of report.matchAll(/<svrl:failed-assert\b([^>]*)>[\s\S]*?<svrl:text>([\s\S]*?)<\/svrl:text>/g)) {
    findings.push({
      id: /\bid="([^"]+)"/.exec(m[1]!)?.[1] ?? '?',
      level: /\bflag="([^"]+)"/.exec(m[1]!)?.[1] ?? '?',
      text: m[2]!.replace(/\s+/g, ' ').trim(),
    });
  }
  for (const m of report.matchAll(/<rep:message\b([^>]*)>([\s\S]*?)<\/rep:message>/g)) {
    findings.push({
      id: /\bcode="([^"]+)"/.exec(m[1]!)?.[1] ?? 'schema',
      level: /\blevel="([^"]+)"/.exec(m[1]!)?.[1] ?? '?',
      text: m[2]!.replace(/\s+/g, ' ').trim(),
    });
  }
  // Daemon contract (docs/daemon.md): 200 = acceptable, 406 = not acceptable.
  return { http: res.status, accepted: res.status === 200, scenario, findings };
}

interface MustangResult {
  exitCode: number;
  status: string; // overall
  pdfStatus: string;
  xmlStatus: string;
  pdfaProfile: string; // veraPDF profile Mustang detected
  pdfaCompliant: boolean; // veraPDF verdict alone (the <pdf> status also includes Factur-X XMP checks)
  findings: Finding[];
}

async function mustangValidate(pdfPath: string, reportPath: string): Promise<MustangResult> {
  const r = await inJavaTools([
    'java', '-jar', '/opt/tools/mustang-cli.jar', '--action', 'validate', '--no-notices', '--source', containerPath(pdfPath),
  ]);
  writeFileSync(reportPath, r.stdout + (r.stderr ? `\n<!-- stderr:\n${r.stderr}\n-->` : ''));
  const xmlOut = r.stdout;
  // The report has three <summary> elements: <pdf> part, <xml> part, and the overall one (last).
  const section = (tag: string) => new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`).exec(xmlOut)?.[0] ?? '';
  const statusOf = (s: string) => [...s.matchAll(/<summary status=['"]([^'"]+)['"]/g)].at(-1)?.[1] ?? 'NO SUMMARY';
  const findings: Finding[] = [];
  for (const m of xmlOut.matchAll(/<(error|warning)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const text = m[3]!.replace(/\s+/g, ' ').trim();
    findings.push({
      // Prefer the business rule code in the message ("[BR-CO-15]-…"); fall back to Mustang's numeric type.
      id: /^\[([A-Z][A-Z0-9-]+)\]/.exec(text)?.[1] ?? `type-${/\btype=['"]([^'"]+)['"]/.exec(m[2]!)?.[1] ?? '?'}`,
      level: m[1]!,
      text: text.slice(0, 300),
    });
  }
  return {
    exitCode: r.code,
    status: statusOf(xmlOut),
    pdfStatus: statusOf(section('pdf')),
    xmlStatus: statusOf(section('xml')),
    pdfaProfile: /profileName="([^"]+)"/.exec(xmlOut)?.[1] ?? 'n/a',
    pdfaCompliant: /<validationReport\b[^>]*isCompliant="true"/.test(xmlOut),
    findings,
  };
}

async function gotenbergPdf(html: string, stages: object[], extraFiles: Record<string, string> = {}) {
  const form = new FormData();
  form.append('files', new Blob([html], { type: 'text/html' }), 'index.html');
  for (const [name, data] of Object.entries(extraFiles)) form.append('files', new Blob([data]), name);
  form.append('stages', JSON.stringify(stages));
  const res = await fetch(`${GOTENBERG}/forms/chromium/convert/html`, { method: 'POST', body: form });
  if (!res.ok) throw new Error(`Gotenberg ${res.status}: ${await res.text()}`);
  return {
    pdf: new Uint8Array(await res.arrayBuffer()),
    residual: res.headers.get('Gotenberg-Remediation-Residual'),
    rolledBack: res.headers.get('Gotenberg-Remediation-Rolled-Back'),
  };
}

const generate = async (inv: InvoiceData, totals: Totals, format: string, pdf?: Uint8Array) =>
  invoiceService.generate(toLibraryInput(inv, totals, customizationId(format)), {
    format,
    lang: 'de-de',
    ...(pdf ? { pdf: { buffer: pdf, filename: 'invoice.pdf', mimetype: 'application/pdf' } } : {}),
  });

// ---------- one pass through the chain ----------

interface ChainResult {
  dir: string;
  timings: Record<string, number>;
  gotenberg: { residual: string | null; rolledBack: string | null };
  kositEn16931: KositResult;
  kositXrechnung: KositResult;
  mustangZugferd: MustangResult;
  combine: { exitCode: number; stderrTail: string };
}

async function chain(label: string, inv: InvoiceData, totals: Totals): Promise<ChainResult> {
  const dir = join(OUT, label);
  mkdirSync(dir, { recursive: true });
  const timings: Record<string, number> = {};
  const p = (f: string) => join(dir, f);

  // a. XML
  const en16931 = String(await timed(timings, 'a1_generate_en16931_cii', () => generate(inv, totals, FORMATS.en16931)));
  writeFileSync(p('en16931-cii.xml'), en16931);
  const xrechnung = String(await timed(timings, 'a2_generate_xrechnung_cii', () => generate(inv, totals, FORMATS.xrechnung)));
  writeFileSync(p('xrechnung-cii.xml'), xrechnung);

  // b. HTML → Gotenberg (Chromium) → remediate stage → PDF/A-3b
  const html = await timed(timings, 'b1_render_html', async () => renderHtml(inv, totals));
  writeFileSync(p('invoice.html'), html);
  const g = await timed(timings, 'b2_gotenberg_pdfa3b', () => gotenbergPdf(html, [{ op: 'remediate', profile: 'PDF/A-3b' }]));
  writeFileSync(p('invoice-pdfa3b.pdf'), g.pdf);

  // c. Mustang combine: Factur-X 1.0 = ZUGFeRD 2.1+ (attachment factur-x.xml), profile EN16931.
  //    `--format zf` was tried first: it writes the legacy ZUGFeRD 2.0 layout (zugferd-invoice.xml, 2p0).
  const combine = await timed(timings, 'c_mustang_combine', () =>
    inJavaTools([
      'java', '-jar', '/opt/tools/mustang-cli.jar', '--action', 'combine',
      '--source', containerPath(p('invoice-pdfa3b.pdf')),
      '--source-xml', containerPath(p('en16931-cii.xml')),
      '--out', containerPath(p('zugferd-mustang.pdf')),
      '--format', 'fx', '--version', '2', '--profile', 'E', '--no-additional-attachments',
    ]),
  );

  // d. Validation
  const kositEn16931 = await timed(timings, 'd1_kosit_daemon_en16931', () =>
    kositValidate(en16931, 'en16931-cii.xml', p('kosit-en16931-report.xml')),
  );
  const kositXrechnung = await timed(timings, 'd2_kosit_daemon_xrechnung', () =>
    kositValidate(xrechnung, 'xrechnung-cii.xml', p('kosit-xrechnung-report.xml')),
  );
  const mustangZugferd = await timed(timings, 'd3_mustang_validate_zugferd', () =>
    mustangValidate(p('zugferd-mustang.pdf'), p('mustang-zugferd-report.xml')),
  );

  return {
    dir,
    timings,
    gotenberg: { residual: g.residual, rolledBack: g.rolledBack },
    kositEn16931,
    kositXrechnung,
    mustangZugferd,
    combine: { exitCode: combine.code, stderrTail: combine.stderr.slice(-500) },
  };
}

/** PDF/A id and Factur-X/ZUGFeRD XMP fields, read from the (uncompressed) XMP packet. */
function xmpInfo(pdfPath: string) {
  const raw = readFileSync(pdfPath).toString('latin1');
  const fields = [...raw.matchAll(/<(pdfaid|fx|zf):(\w+)>([^<]+)</g)].map((m) => `${m[1]}:${m[2]}=${m[3]}`);
  return [...new Set(fields)].sort();
}

// ---------- f. comparison: other ways to produce the hybrid PDF ----------

async function comparisons(totals: Totals, pdfa: Uint8Array, xml: string, html: string) {
  const dir = join(OUT, 'compare');
  mkdirSync(dir, { recursive: true });
  const timings: Record<string, number> = {};

  // f0. PDF/A conformance of the bare Gotenberg output (the XML part is expected to fail: no XML embedded).
  writeFileSync(join(dir, 'invoice-pdfa3b.pdf'), pdfa);
  const bareGotenberg = await mustangValidate(join(dir, 'invoice-pdfa3b.pdf'), join(dir, 'mustang-bare-pdfa3b-report.xml'));

  // f1. The library's own Factur-X/ZUGFeRD output, fed with our Gotenberg PDF/A-3b.
  let library: { error?: string; mustang?: MustangResult } = {};
  try {
    const pdf = await timed(timings, 'f1_library_facturx_en16931', () => generate(fixture, totals, FORMATS.facturX, pdfa));
    writeFileSync(join(dir, 'facturx-library.pdf'), pdf as Uint8Array);
    library.mustang = await mustangValidate(join(dir, 'facturx-library.pdf'), join(dir, 'mustang-facturx-library-report.xml'));
  } catch (e) {
    library = { error: String(e) };
  }

  // f2. Gotenberg 9's own Factur-X remediation (documented in its e-invoice cookbook).
  let gotenberg: { error?: string; residual?: string | null; mustang?: MustangResult } = {};
  try {
    const g = await timed(timings, 'f2_gotenberg_facturx', () =>
      gotenbergPdf(html, [{ op: 'remediate', profile: 'Factur-X', xml: 'invoice.xml', level: 'EN 16931' }], {
        'invoice.xml': xml,
      }),
    );
    writeFileSync(join(dir, 'facturx-gotenberg.pdf'), g.pdf);
    gotenberg = {
      residual: g.residual,
      mustang: await mustangValidate(join(dir, 'facturx-gotenberg.pdf'), join(dir, 'mustang-facturx-gotenberg-report.xml')),
    };
  } catch (e) {
    gotenberg = { error: String(e) };
  }
  return {
    timings,
    bareGotenberg: {
      pdfaCompliant: bareGotenberg.pdfaCompliant,
      pdfaProfile: bareGotenberg.pdfaProfile,
      mustangPdfStatus: bareGotenberg.pdfStatus, // expected invalid: no Factur-X XMP on a bare PDF
      xmp: xmpInfo(join(dir, 'invoice-pdfa3b.pdf')),
    },
    library: { ...library, xmp: library.error ? [] : xmpInfo(join(dir, 'facturx-library.pdf')) },
    gotenberg: { ...gotenberg, xmp: gotenberg.error ? [] : xmpInfo(join(dir, 'facturx-gotenberg.pdf')) },
  };
}

// ---------- g. KoSIT one-shot CLI vs daemon ----------

async function kositCliOnce(xmlPath: string) {
  const reportDir = join(OUT, 'kosit-cli');
  mkdirSync(reportDir, { recursive: true });
  const timings: Record<string, number> = {};
  // Baseline: cost of `docker compose exec` itself, so it can be subtracted from the CLI time.
  const baseline: number[] = [];
  for (let i = 0; i < 3; i++) {
    const t: Record<string, number> = {};
    await timed(t, 'x', () => inJavaTools(['true']));
    baseline.push(t.x!);
  }
  const r = await timed(timings, 'kosit_cli_one_shot', () =>
    inJavaTools([
      'java', '-jar', '/opt/tools/validator.jar',
      '-s', '/opt/tools/xrechnung-config/scenarios.xml', '-r', '/opt/tools/xrechnung-config',
      '-o', containerPath(reportDir), containerPath(xmlPath),
    ]),
  );
  return { ms: timings.kosit_cli_one_shot!, execBaselineMs: baseline, exitCode: r.code, stdoutTail: r.stdout.slice(-400) };
}

// ---------- main ----------

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return { median: s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2), max: s[s.length - 1]!, runs: s };
};

async function main() {
  // Empty out/ but keep the directory itself: it is bind-mounted into java-tools as /work.
  mkdirSync(OUT, { recursive: true });
  for (const entry of readdirSync(OUT)) rmSync(join(OUT, entry), { recursive: true, force: true });
  mkdirSync(SAMPLES, { recursive: true });

  const totals = computeTotals(fixture);

  // Positive runs (5x) for timings; run 1 is also the functional result.
  const runs: ChainResult[] = [];
  for (let i = 1; i <= RUNS; i++) {
    process.stdout.write(`positive run ${i}/${RUNS}… `);
    runs.push(await chain(`run-${i}`, fixture, totals));
    console.log('done');
  }
  const first = runs[0]!;

  // e. Negative test: grand total off by 1.00 EUR (BT-112 and BT-115), everything else correct.
  console.log('negative run…');
  const broken: Totals = { ...totals, taxInclusive: cents(totals.taxInclusive + 100), payable: cents(totals.payable + 100) };
  const negative = await chain('negative', fixture, broken);

  // f. Comparisons
  console.log('comparisons…');
  const compare = await comparisons(
    totals,
    new Uint8Array(readFileSync(join(first.dir, 'invoice-pdfa3b.pdf'))),
    readFileSync(join(first.dir, 'en16931-cii.xml'), 'utf8'),
    readFileSync(join(first.dir, 'invoice.html'), 'utf8'),
  );

  // g. CLI vs daemon
  console.log('KoSIT one-shot CLI…');
  const cli = await kositCliOnce(join(first.dir, 'en16931-cii.xml'));

  const steps = Object.keys(first.timings);
  const timingStats = Object.fromEntries(steps.map((s) => [s, stats(runs.map((r) => r.timings[s]!))]));

  const summary = {
    date: new Date().toISOString(),
    libraryFormats: Object.fromEntries(Object.values(FORMATS).map((f) => [f, customizationId(f)])),
    totals,
    positive: {
      gotenberg: first.gotenberg,
      combine: first.combine,
      kositEn16931: first.kositEn16931,
      kositXrechnung: first.kositXrechnung,
      mustangZugferd: first.mustangZugferd,
      zugferdXmp: xmpInfo(join(first.dir, 'zugferd-mustang.pdf')),
      allRunsPassed: runs.every(
        (r) => r.kositEn16931.accepted && r.kositXrechnung.accepted && r.mustangZugferd.status === 'valid',
      ),
    },
    negative: {
      injected: { taxInclusive: broken.taxInclusive, payable: broken.payable },
      combine: negative.combine,
      kositEn16931: negative.kositEn16931,
      kositXrechnung: negative.kositXrechnung,
      mustangZugferd: negative.mustangZugferd,
    },
    compare,
    timings: timingStats,
    kositCliVsDaemon: { cli, daemonEn16931: timingStats['d1_kosit_daemon_en16931'] },
  };
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(summary, null, 2));

  // Samples for review (fictitious data only).
  for (const f of ['en16931-cii.xml', 'xrechnung-cii.xml', 'invoice-pdfa3b.pdf', 'zugferd-mustang.pdf']) {
    copyFileSync(join(first.dir, f), join(SAMPLES, f));
  }
  copyFileSync(join(negative.dir, 'en16931-cii.xml'), join(SAMPLES, 'negative-en16931-cii.xml'));
  for (const f of ['facturx-library.pdf', 'facturx-gotenberg.pdf']) {
    try {
      copyFileSync(join(OUT, 'compare', f), join(SAMPLES, f));
    } catch {
      /* comparison may have failed; reported in results.json */
    }
  }

  const verdict = (ok: boolean) => (ok ? 'PASS' : 'FAIL');
  const p = summary.positive;
  const n = summary.negative;
  console.log('\n=== RESULT ===');
  console.log(`KoSIT EN16931  : ${verdict(p.kositEn16931.accepted)} (HTTP ${p.kositEn16931.http}, ${p.kositEn16931.scenario})`);
  console.log(`KoSIT XRechnung: ${verdict(p.kositXrechnung.accepted)} (HTTP ${p.kositXrechnung.http}, ${p.kositXrechnung.scenario})`);
  console.log(`Mustang ZUGFeRD: ${verdict(p.mustangZugferd.status === 'valid')} (status ${p.mustangZugferd.status})`);
  console.log(`veraPDF (via Mustang): Gotenberg output ${compare.bareGotenberg.pdfaProfile} compliant=${compare.bareGotenberg.pdfaCompliant}; ZUGFeRD ${p.mustangZugferd.pdfaProfile} compliant=${p.mustangZugferd.pdfaCompliant}`);
  console.log(`All ${RUNS} runs passed: ${p.allRunsPassed}`);
  const rejected = !n.kositEn16931.accepted && !n.kositXrechnung.accepted && n.mustangZugferd.status !== 'valid';
  console.log(`Negative rejected by all validators: ${rejected}`);
  console.log(`  KoSIT EN16931 rules  : ${[...new Set(n.kositEn16931.findings.map((f) => f.id))].join(', ')}`);
  console.log(`  KoSIT XRechnung rules: ${[...new Set(n.kositXrechnung.findings.map((f) => f.id))].join(', ')}`);
  console.log(`  Mustang              : ${n.mustangZugferd.status} ${[...new Set(n.mustangZugferd.findings.map((f) => f.id))].join(', ')}`);
  console.log(`Library Factur-X   → Mustang: ${compare.library.error ?? compare.library.mustang?.status}`);
  console.log(`Gotenberg Factur-X → Mustang: ${compare.gotenberg.error ?? compare.gotenberg.mustang?.status}`);
  console.log(`\nresults: ${join(OUT, 'results.json')}`);
  process.exitCode = p.allRunsPassed && rejected ? 0 : 1;
}

await main();
