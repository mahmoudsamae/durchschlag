import { expect, test, type Page } from '@playwright/test';

import { isMobile, openPath, seriousViolations, THEMES } from './helpers';

// The guided tour over fixture pages (/styleguide/pages/tour): keyboard, focus, announcements, 390 px. What the server
// remembers is tested against PostgreSQL (lib/auth/actions.db.test.ts, packages/db onboarding.test.ts).

const START = '/styleguide/pages/tour';
const card = (page: Page) => page.getByTestId('tour-card');
const spot = (page: Page) => page.getByTestId('tour-spot');

/** From the help button, or from the menu on a phone. */
async function startTour(page: Page): Promise<void> {
  if (isMobile(page) && (page.viewportSize()?.width ?? 0) < 960) {
    await page.getByRole('button', { name: 'Menü öffnen' }).click();
  }
  await page.getByRole('button', { name: 'Hilfe' }).click();
  await page.getByRole('button', { name: 'Rundgang starten' }).click();
  await expect(card(page)).toContainText('Schritt 1 von 7');
}

/** The part the step explains is on screen and the card does not cover its start. */
async function targetIsFree(page: Page): Promise<void> {
  await expect(spot(page)).toBeVisible({ timeout: 15_000 });
  await expect(async () => {
    const [target, own] = await Promise.all([spot(page).boundingBox(), card(page).boundingBox()]);
    const height = page.viewportSize()?.height ?? 0;
    expect(target).not.toBeNull();
    expect(own).not.toBeNull();
    if (!target || !own) return;
    const header = await page.locator('[data-app-header]').boundingBox();
    expect(target.y).toBeGreaterThanOrEqual((header?.y ?? 0) + (header?.height ?? 0));
    expect(target.y).toBeLessThan(height);
    expect(own.x).toBeGreaterThanOrEqual(0);
    expect(own.y).toBeGreaterThanOrEqual(0);
    expect(own.x + own.width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
    expect(own.y + own.height).toBeLessThanOrEqual(height);
    if (isMobile(page)) expect(target.y).toBeLessThan(own.y);
  }).toPass({ timeout: 10_000 });
}

test('the whole tour with the arrow keys: every page, every target, the focus stays', async ({
  page,
}) => {
  test.slow();
  await openPath(page, START);
  await startTour(page);
  const next = card(page).getByRole('button', { name: 'Weiter' });
  await expect(next).toBeFocused();
  await targetIsFree(page);

  const steps: readonly [string, RegExp, boolean][] = [
    ['Schritt 2 von 7', /review\/baeckerei$/, true],
    ['Schritt 3 von 7', /review\/baeckerei$/, true],
    ['Schritt 4 von 7', /review\/baeckerei$/, true],
    // No finalized fixture: explained in the middle, without a ring.
    ['Schritt 5 von 7', /review\/baeckerei$/, false],
    ['Schritt 6 von 7', /review\/baeckerei$/, false],
    ['Schritt 7 von 7', /incoming-bank$/, true],
  ];
  for (const [progress, url, points] of steps) {
    await page.keyboard.press('ArrowRight');
    await expect(card(page).locator('[aria-live="polite"]')).toContainText(progress);
    await expect(page).toHaveURL(url, { timeout: 15_000 });
    if (points) await targetIsFree(page);
    else await expect(spot(page)).toHaveCount(0);
    expect(await card(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }

  await page.keyboard.press('ArrowLeft');
  await expect(card(page)).toContainText('Schritt 6 von 7');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(card(page)).toHaveCount(0);
});

test('Escape ends the tour and the keyboard is back in the top bar', async ({ page }) => {
  await openPath(page, START);
  await startTour(page);
  await page.keyboard.press('Tab');
  expect(await card(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(card(page)).toHaveCount(0);
  await expect(page.locator('[data-tour-return]:focus')).toBeVisible();
});

test('the command palette starts the tour', async ({ page }) => {
  await openPath(page, START);
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox').fill('Rundgang');
  await page.keyboard.press('Enter');
  await expect(card(page)).toContainText('Schritt 1 von 7');
});

test('without a company there is no tour, but the shortcuts are there', async ({ page }) => {
  await openPath(page, '/styleguide/pages/list');
  if (isMobile(page) && (page.viewportSize()?.width ?? 0) < 960) {
    await page.getByRole('button', { name: 'Menü öffnen' }).click();
  }
  await page.getByRole('button', { name: 'Hilfe' }).click();
  const dialog = page.getByRole('dialog', { name: 'Hilfe' });
  await expect(dialog).toContainText('Strg Enter');
  await expect(dialog.getByRole('button', { name: 'Rundgang starten' })).toHaveCount(0);
});

for (const theme of THEMES) {
  test(`a step passes axe (${theme})`, async ({ page }) => {
    await openPath(page, START, theme);
    await startTour(page);
    await targetIsFree(page);
    expect(await seriousViolations(page)).toEqual([]);
  });
}
