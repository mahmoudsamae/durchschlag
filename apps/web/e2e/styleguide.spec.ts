import { join } from 'node:path';

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const THEMES = ['light', 'dark'] as const;
const LOCALES = ['de', 'en'] as const;
const SCREENSHOT_DIR = join(import.meta.dirname, '..', '..', '..', 'docs', 'screenshots');

async function open(page: Page, theme: string, locale: string): Promise<void> {
  await page.context().addCookies([
    { name: 'theme', value: theme, domain: '127.0.0.1', path: '/' },
    { name: 'locale', value: locale, domain: '127.0.0.1', path: '/' },
  ]);
  await page.goto('/styleguide');
  await page.evaluate(() => document.fonts.ready);
}

async function seriousViolations(page: Page) {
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

for (const theme of THEMES) {
  for (const locale of LOCALES) {
    test(`styleguide renders and passes axe (${theme}, ${locale})`, async ({ page }) => {
      await open(page, theme, locale);
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });
  }

  test(`dialog passes axe while open (${theme})`, async ({ page }) => {
    await open(page, theme, 'de');
    await page.getByRole('button', { name: 'Dialog öffnen' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });
}

test('the page never scrolls sideways', async ({ page }) => {
  await open(page, 'light', 'de');
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('the invoice paper stays light in dark mode', async ({ page }) => {
  await open(page, 'dark', 'de');
  const colors = await page.evaluate(() => {
    const sheet = document.querySelector('#forms [data-surface="sheet"]') as Element;
    return {
      body: getComputedStyle(document.body).backgroundColor,
      sheet: getComputedStyle(sheet).backgroundColor,
      label: getComputedStyle(sheet.querySelector('label') as Element).color,
      input: getComputedStyle(sheet.querySelector('input') as Element).backgroundColor,
    };
  });
  expect(colors.body).toBe('rgb(11, 19, 16)');
  expect(colors.sheet).toBe('rgb(255, 255, 255)');
  // Text and controls on the paper use the light values (ink, light panel), not the night values.
  expect(colors.label).toBe('rgb(16, 26, 22)');
  expect(colors.input).toBe('rgb(251, 251, 247)');
});

test('fonts are self-hosted: no request leaves for Google', async ({ page }) => {
  const external: string[] = [];
  const fonts: string[] = [];
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.hostname !== '127.0.0.1') external.push(req.url());
    if (req.resourceType() === 'font') fonts.push(url.pathname);
  });
  await open(page, 'light', 'de');
  await page.waitForLoadState('networkidle');
  expect(external).toEqual([]);
  expect(fonts.length).toBeGreaterThan(0);
  expect(fonts.every((p) => p.startsWith('/_next/static/media/'))).toBe(true);
});

test('theme and language switch through the shell controls', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) < 960, 'phones switch in the menu (shell.spec.ts)');
  await open(page, 'light', 'de');
  const bar = page.getByRole('banner');
  await bar.getByRole('button', { name: 'Dunkle Darstellung' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  // Next.js runs server actions one after another: this one waits for the theme action and its re-render,
  // which took more than 5 s with the whole suite running in parallel (never lost, only late).
  await bar.getByRole('button', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en', { timeout: 20_000 });
  await expect(bar.getByRole('button', { name: 'English' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(bar.getByRole('button', { name: 'Dark appearance' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('reduced motion stops the skeleton', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, 'light', 'de');
  const animation = await page
    .locator('#loading [aria-hidden="true"]')
    .first()
    .evaluate((el) => getComputedStyle(el).animationName);
  expect(animation).toBe('none');
});

test('with reduced motion the dialog only fades (no movement)', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, 'light', 'de');
  await page.getByRole('button', { name: 'Dialog öffnen' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const transforms = await dialog.evaluate(async (el) => {
    const seen: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      seen.push(getComputedStyle(el).transform);
      await new Promise((r) => setTimeout(r, 20));
    }
    return seen;
  });
  expect(new Set(transforms)).toEqual(new Set(['none']));
});

test('the stamp lands again on request and ends fully inked', async ({ page }) => {
  await open(page, 'light', 'de');
  await page.getByRole('button', { name: 'Stempel erneut setzen' }).click();
  const stamp = page.getByRole('img', { name: /GEPRÜFT/ });
  await expect(stamp).toBeVisible();
  await expect
    .poll(() => stamp.evaluate((el) => getComputedStyle(el.parentElement as Element).opacity))
    .toBe('1');
});

test.describe('keyboard', () => {
  test.skip(({ isMobile }) => isMobile, 'keyboard navigation is checked on desktop');

  test('every interactive component is reachable with Tab and shows a focus ring', async ({
    page,
  }) => {
    await open(page, 'light', 'de');
    const seen = new Map<string, { outline: string; width: number }>();
    await page.locator('body').focus();
    // The shell (sidebar, top bar) comes first: about a dozen stops before the page content.
    for (let i = 0; i < 110; i += 1) {
      await page.keyboard.press('Tab');
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLInputElement | null;
        if (!el || el === document.body) return null;
        const style = getComputedStyle(el);
        const name = el.getAttribute('aria-label') ?? el.labels?.[0]?.textContent ?? el.textContent;
        return {
          key: `${el.tagName.toLowerCase()}${el.getAttribute('type') ? `[${String(el.getAttribute('type'))}]` : ''}:${name.trim().slice(0, 40)}`,
          outline: style.outlineStyle,
          width: Number.parseFloat(style.outlineWidth),
        };
      });
      if (info) seen.set(info.key, { outline: info.outline, width: info.width });
    }
    const keys = [...seen.keys()];
    const expected = [
      'a:Zum Inhalt springen',
      'a:Gestaltungssystem',
      'button[button]:Suchen oder BefehlStrg K',
      'button[submit]:EN (English)',
      'button[submit]:Dunkle Darstellung',
      'button[button]:Rechnung erzeugen',
      'button[button]:Stempel erneut setzen',
      'button[button]:Nächster Status',
      'button[button]:Entwurf speichern',
      'button[button]:Abbrechen',
      'button[button]:Stornieren',
      'input[text]:Rechnungsnummer',
      'input[text]:Nettobetrag',
      'select:Umsatzsteuer',
      'input[checkbox]:Kleinunternehmer',
      'input[text]:IBAN',
      'button[button]:Dialog öffnen',
      'button[button]:Hinweis zeigen',
    ];
    for (const key of expected) expect(keys, `not reached with Tab: ${key}`).toContain(key);
    for (const [key, ring] of seen) {
      expect(ring.outline, `no focus ring on ${key}`).not.toBe('none');
      expect(ring.width, `focus ring too thin on ${key}`).toBeGreaterThanOrEqual(2);
    }
  });

  test('controls work without a mouse: amount, checkbox, select, dialog and toast', async ({
    page,
  }) => {
    await open(page, 'light', 'de');

    const amount = page.getByLabel('Nettobetrag').first();
    await amount.focus();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('1234,5');
    await page.keyboard.press('Tab');
    await expect(amount).toHaveValue('1.234,50');
    await expect(amount).toHaveCSS('text-align', 'right');
    await expect(amount).toHaveCSS('font-variant-numeric', 'tabular-nums');

    const box = page.getByRole('checkbox', { name: 'Kleinunternehmer' });
    await box.focus();
    await page.keyboard.press('Space');
    await expect(box).toBeChecked();

    const select = page.getByLabel('Umsatzsteuer');
    await select.focus();
    await page.keyboard.press('ArrowDown');
    await expect(select).toHaveValue('7');

    const trigger = page.getByRole('button', { name: 'Dialog öffnen' });
    await trigger.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Rechnung stornieren?' });
    await expect(dialog).toBeVisible();
    for (let i = 0; i < 5; i += 1) {
      await page.keyboard.press('Tab');
      expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();

    await page.getByRole('button', { name: 'Hinweis zeigen' }).focus();
    await page.keyboard.press('Enter');
    const region = page.getByRole('region', { name: /Hinweise/ });
    await expect(region.getByText('Entwurf gespeichert')).toBeVisible();
    // F8 jumps to the toast list inside the labelled region (Radix focuses the list, not the region).
    await page.keyboard.press('F8');
    await expect.poll(() => region.evaluate((r) => r.contains(document.activeElement))).toBe(true);
  });
});

test.describe('screenshots', () => {
  test.skip(
    !process.env['UPDATE_SCREENSHOTS'],
    'set UPDATE_SCREENSHOTS=1 to refresh docs/screenshots',
  );

  for (const theme of THEMES) {
    test(`styleguide ${theme}`, async ({ page }, info) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await open(page, theme, 'de');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, `styleguide-${theme}-${info.project.name}.jpg`),
        // JPEG: the paper grain makes full-page PNGs 2-4 MB each.
        type: 'jpeg',
        quality: 85,
        fullPage: true,
        animations: 'disabled',
      });
    });
  }
});
