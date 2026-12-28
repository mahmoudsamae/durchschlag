import { join } from 'node:path';

import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';

// Shared by the e2e specs. The functional specs run with reduced motion (playwright.config.ts); only
// visual.spec.ts runs with motion.

export const THEMES = ['light', 'dark'] as const;
export const SCREENSHOT_DIR = join(import.meta.dirname, '..', '..', '..', 'docs', 'screenshots');

/** Sets the theme and language cookies, opens `path` and waits for the fonts. */
export async function openPath(
  page: Page,
  path: string,
  theme = 'light',
  locale = 'de',
): Promise<void> {
  await page.context().addCookies([
    { name: 'theme', value: theme, domain: '127.0.0.1', path: '/' },
    { name: 'locale', value: locale, domain: '127.0.0.1', path: '/' },
  ]);
  await page.goto(path);
  await page.evaluate(() => document.fonts.ready);
  await shellReady(page);
}

/** The page is hydrated: the shell has attached its keyboard shortcuts (top-bar.tsx). */
export async function shellReady(page: Page): Promise<void> {
  await expect(page.locator('html[data-shell-ready]')).toBeAttached({ timeout: 15_000 });
}

/** A review demo. */
export const openReview = (page: Page, id = 'baeckerei', theme = 'light', locale = 'de') =>
  openPath(page, `/styleguide/review/${id}`, theme, locale);

/** Picks what the fake pipeline answers to "Prüfen" (the test server runs with DURCHSCHLAG_FAKE_PIPELINE=1). */
export async function fakePipeline(page: Page, outcome: 'pass' | 'reject' | 'down'): Promise<void> {
  await page
    .context()
    .addCookies([
      { name: 'durchschlag-fake-pipeline', value: outcome, domain: '127.0.0.1', path: '/' },
    ]);
}

export const check = (page: Page) => page.getByRole('button', { name: /^Prüfen/ }).click();

/** The review screen switches to tabs below 64rem. */
export const isMobile = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 1024;

/** On the phone layout the original lives in its own tab. */
export async function showOriginal(page: Page): Promise<void> {
  if (isMobile(page)) await page.getByRole('tab', { name: 'Original' }).click();
}

export async function waitForPdf(page: Page): Promise<void> {
  await expect(page.locator('[data-path]').first()).toBeAttached({ timeout: 30_000 });
}

/** The original is drawn (on the phone layout: in its tab). */
export async function waitForPdfIn(page: Page): Promise<void> {
  await showOriginal(page);
  await waitForPdf(page);
}

/** Opens the X-ray fully with the keyboard and waits for the XML of the draft. */
export async function openXray(page: Page): Promise<void> {
  await showOriginal(page);
  const slider = page.getByRole('slider', { name: 'Durchschlag: Papier und XML' });
  await slider.focus();
  await page.keyboard.press('Home');
  // A fresh server's first X-ray is a cold server action (see review.spec.ts): allow it 15 s.
  await expect(page.getByTestId('xray-xml')).toContainText('urn:cen.eu:en16931:2017', {
    timeout: 15_000,
  });
}

/** Never photograph a loading original: wait until it is drawn wherever it is on screen. */
export async function originalDrawn(page: Page): Promise<void> {
  if (await page.getByRole('region', { name: 'Original' }).isVisible()) await waitForPdf(page);
  await expect(page.getByText('Das Original wird geladen.')).toBeHidden({ timeout: 30_000 });
}

/** A viewport screenshot with `focus` scrolled into the middle of the screen, the original fully drawn. */
export async function shot(page: Page, file: string, focus: Locator): Promise<void> {
  await originalDrawn(page);
  await focus.evaluate((el) => {
    el.scrollIntoView({ block: 'center' });
  });
  await page.screenshot({
    path: join(SCREENSHOT_DIR, file),
    type: 'jpeg',
    quality: 85,
    animations: 'disabled',
  });
}

export async function seriousViolations(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  const serious = result.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  console.log(
    `axe: ${String(result.passes.length)} rules passed, ${String(result.violations.length)} violations ` +
      `(${String(serious.length)} serious/critical)` +
      (result.violations.length
        ? `: ${result.violations.map((v) => `${v.id} [${String(v.impact)}]`).join(', ')}`
        : ''),
  );
  return serious.map((v) => ({
    id: v.id,
    impact: v.impact,
    nodes: v.nodes.map((n) => n.target.join(' ')),
  }));
}
