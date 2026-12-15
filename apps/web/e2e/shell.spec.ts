import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// App shell (ADR-0011): sidebar, top bar, command palette, theme toggle, language switch, mobile drawer.

const THEMES = ['light', 'dark'] as const;

async function open(page: Page, path = '/', theme = 'light', locale = 'de'): Promise<void> {
  await page.context().addCookies([
    { name: 'theme', value: theme, domain: '127.0.0.1', path: '/' },
    { name: 'locale', value: locale, domain: '127.0.0.1', path: '/' },
  ]);
  await page.goto(path);
  await page.evaluate(() => document.fonts.ready);
}

const isMobile = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 960;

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

const palette = (page: Page) => page.getByRole('dialog', { name: 'Befehle' });
const toggle = (page: Page) => page.getByRole('button', { name: 'Dunkle Darstellung' });

for (const theme of THEMES) {
  test(`home passes axe (${theme})`, async ({ page }) => {
    await open(page, '/', theme);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test(`command palette passes axe while open (${theme})`, async ({ page }) => {
    await open(page, '/demo/review/baeckerei', theme);
    await page.getByRole('button', { name: 'Suchen oder Befehl' }).click();
    await expect(palette(page)).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test(`mobile menu passes axe while open (${theme})`, async ({ page }) => {
    test.skip(!isMobile(page), 'the menu button exists below the breakpoint only');
    await open(page, '/demo/review/baeckerei', theme);
    await page.getByRole('button', { name: 'Menü öffnen' }).click();
    await expect(page.getByRole('dialog', { name: 'Menü' })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });
}

test('Ctrl+K opens the palette; typing filters and Enter navigates', async ({ page }) => {
  await open(page);
  await page.keyboard.press('Control+k');
  const input = palette(page).getByRole('combobox');
  await expect(input).toBeFocused();
  await input.fill('gestaltung');
  await expect(palette(page).getByRole('option')).toHaveText(['Gestaltungssystem']);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/styleguide$/);
  await expect(palette(page)).toHaveCount(0);
});

test('palette: arrow keys move the active option, Escape returns focus', async ({ page }) => {
  await open(page);
  const opener = page.getByRole('button', { name: 'Suchen oder Befehl' });
  await opener.click();
  const input = palette(page).getByRole('combobox');
  const options = palette(page).getByRole('option');
  await expect(input).toHaveAttribute(
    'aria-activedescendant',
    (await options.nth(0).getAttribute('id')) ?? '',
  );
  await page.keyboard.press('ArrowDown');
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(input).toHaveAttribute(
    'aria-activedescendant',
    (await options.nth(1).getAttribute('id')) ?? '',
  );
  await page.keyboard.press('Escape');
  await expect(palette(page)).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('palette commands switch the language', async ({ page }) => {
  await open(page);
  await page.keyboard.press('Control+k');
  await palette(page).getByRole('combobox').fill('englisch');
  await page.keyboard.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('button', { name: 'Dark appearance' })).toBeVisible();
});

test('the theme toggle switches at once and the choice survives a reload', async ({ page }) => {
  await open(page);
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'false');
  await toggle(page).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(11, 19, 16)');
  // The cookie is httpOnly; wait for the server action, then a fresh request must render dark.
  await page.waitForLoadState('networkidle');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('the theme toggle reveals the new theme with a View Transition', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const original = document.startViewTransition.bind(document);
    (window as unknown as { vt: number }).vt = 0;
    document.startViewTransition = ((cb?: () => void) => {
      (window as unknown as { vt: number }).vt += 1;
      return original(cb);
    }) as typeof document.startViewTransition;
  });
  await toggle(page).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => (window as unknown as { vt: number }).vt)).toBe(1);
});

test('with reduced motion the theme changes instantly (no View Transition)', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await page.evaluate(() => {
    (window as unknown as { vt: number }).vt = 0;
    document.startViewTransition = (() => {
      (window as unknown as { vt: number }).vt += 1;
      throw new Error('must not be called');
    }) as typeof document.startViewTransition;
  });
  await toggle(page).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => (window as unknown as { vt: number }).vt)).toBe(0);
});

test('theme and language switch without JavaScript', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL: baseURL ?? '' });
  const page = await context.newPage();
  await open(page);
  await toggle(page).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  if (!isMobile(page)) {
    await page.getByRole('banner').getByRole('button', { name: 'English' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  }
  await context.close();
});

test('desktop: the sidebar marks the current page', async ({ page }) => {
  test.skip(isMobile(page), 'the sidebar is hidden on phones');
  await open(page, '/demo/review/fliesen');
  const nav = page.getByRole('navigation', { name: 'Hauptnavigation' });
  await expect(nav).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Fliesen Muster GmbH' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByRole('navigation', { name: 'Sie sind hier' })).toContainText(
    'Fliesen Muster GmbH',
  );
  await expect(page.getByRole('button', { name: 'Menü öffnen' })).toBeHidden();
});

test('mobile: sidebar hidden, the menu drawer navigates and closes', async ({ page }) => {
  test.skip(!isMobile(page), 'phones only');
  await open(page, '/');
  await expect(page.getByRole('navigation', { name: 'Hauptnavigation' })).toBeHidden();
  await expect(page.getByRole('banner').getByRole('link', { name: 'Durchschlag' })).toBeVisible();
  await page.getByRole('button', { name: 'Menü öffnen' }).click();
  const menu = page.getByRole('dialog', { name: 'Menü' });
  await menu.getByRole('link', { name: 'Gestaltungssystem' }).click();
  await expect(page).toHaveURL(/\/styleguide$/);
  await expect(menu).toHaveCount(0);
});

test('mobile: Escape closes the menu and returns focus to the menu button', async ({ page }) => {
  test.skip(!isMobile(page), 'phones only');
  await open(page, '/');
  const button = page.getByRole('button', { name: 'Menü öffnen' });
  await button.click();
  await expect(page.getByRole('dialog', { name: 'Menü' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Menü' })).toHaveCount(0);
  await expect(button).toBeFocused();
});

test('mobile: the theme choice in the menu offers "like the system"', async ({ page }) => {
  test.skip(!isMobile(page), 'phones only');
  await open(page, '/', 'dark');
  await page.getByRole('button', { name: 'Menü öffnen' }).click();
  await page
    .getByRole('dialog', { name: 'Menü' })
    .getByRole('button', { name: 'Wie System' })
    .click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'system');
});

for (const path of ['/', '/demo/review/baeckerei']) {
  test(`${path} never scrolls sideways`, async ({ page }) => {
    await open(page, path);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
  });
}
