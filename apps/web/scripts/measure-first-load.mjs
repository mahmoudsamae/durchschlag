// Measures the JavaScript of a first visit to a route. Next.js 16 no longer prints "First Load JS" in
// `next build`, so this replaces it (docs/evidence.md). Two numbers:
// - first load: the scripts referenced by the server HTML (what the browser must fetch to hydrate)
// - until idle: every script fetched until the network is idle (adds lazily loaded chunks)
// Sizes are as transferred by `next start` (compressed) and decoded.
// Usage: node scripts/measure-first-load.mjs [url]   (needs `next start` running)
import { chromium } from '@playwright/test';

const url = process.argv[2] ?? 'http://127.0.0.1:3100/styleguide';
const browser = await chromium.launch();
const page = await browser.newPage();
const response = await page.goto(url, { waitUntil: 'networkidle' });
const html = (await response?.text()) ?? '';
const inHtml = new Set(
  [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => new URL(m[1], url).href),
);
const scripts = await page.evaluate(() =>
  performance
    .getEntriesByType('resource')
    .filter((e) => e.initiatorType === 'script' || e.name.endsWith('.js'))
    .map((e) => ({ name: e.name, transfer: e.encodedBodySize, decoded: e.decodedBodySize })),
);
await browser.close();

const kb = (n) => (n / 1024).toFixed(1);
const report = (label, list) => {
  const t = list.reduce((s, e) => s + e.transfer, 0);
  const d = list.reduce((s, e) => s + e.decoded, 0);
  console.log(
    `${label}: ${String(list.length)} scripts, ${kb(t)} kB transferred, ${kb(d)} kB decoded`,
  );
};
console.log(url);
report(
  'first load',
  scripts.filter((s) => inHtml.has(s.name)),
);
report('until idle', scripts);
