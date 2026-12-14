// Hybrid PDF route comparison and Mustang wrapper timing (ADR-0009). Plain Node, no dependencies.
// Needs the stack from the root compose.yaml (gotenberg, kosit, mustang on 127.0.0.1) and Docker in WSL for the
// one-off tools (Mustang CLI for combine/extract, standalone veraPDF).
//   node services/java-tools/bench/compare-routes.mjs
// Writes services/java-tools/bench/out/<timestamp>/results.json (git-ignored) and prints it. Each run gets a fresh
// folder because the Mustang CLI refuses to overwrite an output file and still exits 0.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, '..', 'test-fixtures');
const OUT = join(HERE, 'out', new Date().toISOString().replaceAll(':', '-').slice(0, 19));
const RUNS = 5;
const IMAGE = 'durchschlag/java-tools:local';
// Standalone veraPDF: the newest image at least 14 days old (v1.30.4 was pushed 2026-12-03).
const VERAPDF =
  'verapdf/cli:v1.30.3@sha256:d74b7026c18a0f171e73c153b617fe6520e1511feb24ca98a348b2bb897669fb';
const GOTENBERG = 'http://127.0.0.1:3000';
const KOSIT = 'http://127.0.0.1:8081';
const MUSTANG = 'http://127.0.0.1:8082';

mkdirSync(OUT, { recursive: true });
const html = readFileSync(join(FIXTURES, 'invoice.html'), 'utf8');
const xml = readFileSync(join(FIXTURES, 'en16931-cii.xml'));

/** WSL path of a Windows path, for docker volume mounts. */
const wslPath = (p) =>
  execFileSync('wsl', ['wslpath', '-a', p.replaceAll('\\', '/')], { encoding: 'utf8' }).trim();
const OUT_WSL = wslPath(OUT);

const docker = (args) =>
  execFileSync('wsl', ['docker', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
const stats = (xs) => ({ median: median(xs), max: Math.max(...xs), runs: xs });

async function timed(fn) {
  const t = performance.now();
  const value = await fn();
  return { value, ms: Math.round(performance.now() - t) };
}

async function gotenberg(stages, withXml) {
  const form = new FormData();
  form.append('files', new Blob([html], { type: 'text/html' }), 'index.html');
  if (withXml) form.append('files', new Blob([xml], { type: 'application/xml' }), 'invoice.xml');
  form.append('stages', JSON.stringify(stages));
  const res = await fetch(`${GOTENBERG}/forms/chromium/convert/html`, {
    method: 'POST',
    body: form,
  });
  if (!res.ok) throw new Error(`gotenberg ${res.status}: ${await res.text()}`);
  return {
    pdf: Buffer.from(await res.arrayBuffer()),
    residual: res.headers.get('Gotenberg-Remediation-Residual'),
  };
}

/** Mustang CLI as a one-off container (fresh JVM); /work is OUT. With `creates`, that file must exist afterwards. */
function mustangCli(args, creates) {
  if (creates && existsSync(join(OUT, creates)))
    throw new Error(`${creates} exists before the run`);
  const out = docker([
    'run',
    '--rm',
    '-v',
    `${OUT_WSL}:/work`,
    '-w',
    '/tmp',
    IMAGE,
    'java',
    '-jar',
    '/opt/tools/mustang-cli.jar',
    ...args,
  ]);
  if (creates && !existsSync(join(OUT, creates)))
    throw new Error(`Mustang CLI did not write ${creates}`);
  return out;
}

async function kosit(body, name) {
  const res = await fetch(`${KOSIT}/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/xml' },
    body,
  });
  const report = await res.text();
  const scenario =
    /<rep:scenarioMatched>[\s\S]*?<s:name>([^<]+)<\/s:name>/.exec(report)?.[1] ?? 'no scenario';
  // The daemon report lists each finding as <rep:message ... level="error" ... code="BR-CO-15">.
  const errors = [
    ...report.matchAll(/<rep:message\b[^>]*\blevel="(?:error|fatal)"[^>]*\bcode="([^"]+)"/g),
  ].map((m) => m[1]);
  return { http: res.status, accepted: res.status === 200, scenario, errors };
}

// The parser above must be able to see an error, or "0 errors" below would mean nothing.
const negative = await kosit(
  readFileSync(join(FIXTURES, 'negative-en16931-cii.xml')),
  'negative.xml',
);
if (negative.http !== 406 || !negative.errors.includes('BR-CO-15')) {
  throw new Error(`KoSIT self-check failed: ${JSON.stringify(negative)}`);
}

async function wrapper(body) {
  const res = await fetch(`${MUSTANG}/validate`, { method: 'POST', body });
  return { http: res.status, ...(await res.json()) };
}

/** Standalone veraPDF, auto-detected flavour (from the PDF's metadata) and explicitly PDF/A-3b. */
function verapdf(file) {
  const run = (flavour) => {
    let out;
    try {
      out = docker([
        'run',
        '--rm',
        '-v',
        `${OUT_WSL}:/data:ro`,
        VERAPDF,
        '--flavour',
        flavour,
        '--format',
        'xml',
        `/data/${file}`,
      ]);
    } catch (error) {
      out = String(error.stdout ?? '');
    }
    const report = /<validationReport\b[^>]*>/.exec(out)?.[0] ?? '';
    return {
      profile: /profileName="([^"]+)"/.exec(report)?.[1] ?? 'n/a',
      compliant: /isCompliant="true"/.test(report),
      failedRules: Number(/<details\b[^>]*failedRules="(\d+)"/.exec(out)?.[1] ?? NaN),
    };
  };
  return { detected: run('0'), as3b: run('3b') };
}

async function checks(file) {
  const pdf = readFileSync(join(OUT, file));
  const extractedName = file.replace(/\.pdf$/, '.extracted.xml');
  mustangCli(
    ['--action', 'extract', '--source', `/work/${file}`, '--out', `/work/${extractedName}`],
    extractedName,
  );
  const extracted = readFileSync(join(OUT, extractedName));
  return {
    bytes: pdf.length,
    embeddedXmlIdenticalToInput: Buffer.compare(extracted, xml) === 0,
    kosit: await kosit(extracted, extractedName),
    mustang: await wrapper(pdf),
    verapdf: verapdf(file),
  };
}

// ---- Route A: one Gotenberg call, Factur-X remediation embeds the XML
const routeA = [];
for (let i = 0; i < RUNS; i++) {
  const r = await timed(() =>
    gotenberg(
      [{ op: 'remediate', profile: 'Factur-X', xml: 'invoice.xml', level: 'EN 16931' }],
      true,
    ),
  );
  writeFileSync(join(OUT, 'route-a.pdf'), r.value.pdf);
  routeA.push({ ms: r.ms, residual: r.value.residual });
}

// ---- Route B: Gotenberg PDF/A-3b, then Mustang combine (one-off JVM, as a service would need its own endpoint)
const routeB = [];
writeFileSync(join(OUT, 'invoice.xml'), xml);
for (let i = 0; i < RUNS; i++) {
  const g = await timed(() => gotenberg([{ op: 'remediate', profile: 'PDF/A-3b' }], false));
  writeFileSync(join(OUT, `route-b-pdfa-${i}.pdf`), g.value.pdf);
  const target = i === RUNS - 1 ? 'route-b.pdf' : `route-b-${i}.pdf`;
  const c = await timed(async () =>
    mustangCli(
      [
        '--action',
        'combine',
        '--source',
        `/work/route-b-pdfa-${i}.pdf`,
        '--source-xml',
        '/work/invoice.xml',
        '--out',
        `/work/${target}`,
        '--format',
        'fx',
        '--version',
        '2',
        '--profile',
        'E',
        '--no-additional-attachments',
      ],
      target,
    ),
  );
  routeB.push({ gotenbergMs: g.ms, combineMs: c.ms, ms: g.ms + c.ms, residual: g.value.residual });
}

// ---- Wrapper (warm JVM) vs CLI (fresh JVM per call), same Mustang version, same PDF
const zugferd = readFileSync(join(FIXTURES, 'zugferd-mustang.pdf'));
writeFileSync(join(OUT, 'zugferd-mustang.pdf'), zugferd);
const wrapperMs = [];
for (let i = 0; i < 11; i++) wrapperMs.push((await timed(() => wrapper(zugferd))).ms);
const cliMs = [];
for (let i = 0; i < 3; i++) {
  cliMs.push(
    (
      await timed(async () =>
        mustangCli([
          '--action',
          'validate',
          '--no-notices',
          '--source',
          '/work/zugferd-mustang.pdf',
        ]),
      )
    ).ms,
  );
}
const emptyRunMs = [];
for (let i = 0; i < 3; i++)
  emptyRunMs.push((await timed(async () => docker(['run', '--rm', IMAGE, 'java', '-version']))).ms);

const results = {
  date: new Date().toISOString(),
  routeA: {
    timings: stats(routeA.map((r) => r.ms)),
    residual: routeA.map((r) => r.residual),
    checks: await checks('route-a.pdf'),
  },
  routeB: {
    timings: stats(routeB.map((r) => r.ms)),
    gotenbergMs: stats(routeB.map((r) => r.gotenbergMs)),
    combineMs: stats(routeB.map((r) => r.combineMs)),
    residual: routeB.map((r) => r.residual),
    checks: await checks('route-b.pdf'),
  },
  mustangValidation: {
    wrapperFirstCallMs: wrapperMs[0],
    wrapperWarm: stats(wrapperMs.slice(1)),
    cliOneOffContainer: stats(cliMs),
    containerStartOverhead: stats(emptyRunMs),
  },
};
writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
