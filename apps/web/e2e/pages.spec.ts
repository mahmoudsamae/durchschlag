import { expect, test, type Page } from '@playwright/test';

import { openPath, seriousViolations, THEMES } from './helpers';

// The invoice list, the dashboard and a settings page (ADR-0011): the real views with fictitious static data on
// /styleguide/pages/* (no database, no sign-in; 404 in production, see lib/fixtures/guard.test.ts). Accessibility
// in both themes and both languages, then keyboard and screen reader behaviour of the interactive parts.

const LOCALES = ['de', 'en'] as const;
const PAGES = [
  'list',
  'list-empty',
  'list-filtered',
  'dashboard',
  'dashboard-new',
  'operator',
  'tour',
  'settings',
  'billing',
  'billing-pro',
  'customers',
  'customer-form',
  'incoming',
  'incoming-detail',
  'incoming-bank',
  'incoming-invalid',
  'demo-start',
  'demo-running',
  'demo-prepare',
  'demo-busy',
  'demo-banner',
] as const;

const isPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 768;

for (const name of PAGES) {
  for (const theme of THEMES) {
    for (const locale of LOCALES) {
      test(`${name} passes axe (${theme}, ${locale})`, async ({ page }) => {
        await openPath(page, `/styleguide/pages/${name}`, theme, locale);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        expect(await seriousViolations(page)).toEqual([]);
      });
    }
  }
}

test('an unknown fixture page answers 404', async ({ page }) => {
  const response = await page.goto('/styleguide/pages/nope');
  expect(response?.status()).toBe(404);
});

test('the list uses no native date picker and no raw select', async ({ page }) => {
  await openPath(page, '/styleguide/pages/list');
  await expect(page.locator('input[type="date"]')).toHaveCount(0);
  // Our Select is a styled native <select> inside a wrapper: it carries the control class.
  for (const select of await page.locator('select').all()) {
    await expect(select.locator('xpath=..')).toHaveCSS('position', 'relative');
  }
});

test('the list: money is right-aligned in mono, status is a badge, the number is a link', async ({
  page,
}) => {
  await openPath(page, '/styleguide/pages/list');
  const row = page.getByRole('row', { name: /2026-0012/ });
  await expect(row.getByRole('link', { name: '2026-0012' })).toHaveAttribute(
    'href',
    /\/invoices\/f1$/,
  );
  const total = row.getByRole('cell', { name: '2.380,00 €' });
  await expect(total).toHaveCSS('text-align', 'right');
  expect(await total.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/mono/i);
  // German date format, not the browser's (US) one.
  await expect(row.getByRole('cell', { name: '18.12.2026' })).toBeVisible();
});

test('sortable headers say how they are sorted (aria-sort) and are links', async ({ page }) => {
  await openPath(page, '/styleguide/pages/list');
  await expect(page.getByRole('columnheader', { name: /Datum/ })).toHaveAttribute(
    'aria-sort',
    'descending',
  );
  await expect(page.getByRole('columnheader', { name: /Nummer/ })).toHaveAttribute(
    'aria-sort',
    'none',
  );
  await expect(page.getByRole('link', { name: 'Nach Brutto sortieren' })).toBeVisible();

  await openPath(page, '/styleguide/pages/list-filtered');
  await expect(page.getByRole('columnheader', { name: /Brutto/ })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
});

test('selecting rows shows a count with bulk actions, select-all selects the page', async ({
  page,
}) => {
  await openPath(page, '/styleguide/pages/list');
  await page.getByRole('checkbox', { name: 'Rechnung 2026-0012 auswählen' }).check();
  const bar = page.getByRole('status').filter({ hasText: 'ausgewählt' });
  await expect(bar).toHaveText(/1 Rechnung ausgewählt/);
  await expect(bar.getByRole('button', { name: 'Auswahl exportieren' })).toBeVisible();

  await page.getByRole('checkbox', { name: 'Alle Rechnungen auf dieser Seite auswählen' }).check();
  await expect(bar).toHaveText(/8 Rechnungen ausgewählt/);

  await bar.getByRole('button', { name: 'Auswahl aufheben' }).click();
  await expect(bar).toHaveCount(0);
});

test('one Exportieren button opens the dialog; the honest CSV label is inside; Escape returns focus', async ({
  page,
}) => {
  await openPath(page, '/styleguide/pages/list');
  // One primary action per view: Exportieren is not the lime button.
  const open = page.getByRole('button', { name: 'Exportieren' });
  await expect(open).toHaveCount(1);
  await expect(page.getByRole('button', { name: /GoBD-ZIP für/ })).toHaveCount(0);

  await open.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await expect(dialog).toBeVisible();

  await dialog.getByLabel('Format').selectOption('csv');
  await expect(dialog).toContainText('DATEV-ähnlich, kein zertifiziertes DATEV-Format');
  // The range needs both dates; the run button says why it does nothing yet.
  await expect(dialog).toContainText('Geben Sie Von und Bis an');
  await dialog.getByLabel('Von').fill('01.12.2026');
  await dialog.getByLabel('Bis').fill('31.12.2026');
  await expect(dialog).not.toContainText('Geben Sie Von und Bis an');
  await expect(dialog.getByRole('button', { name: 'Herunterladen' })).toBeVisible();

  expect(await seriousViolations(page)).toEqual([]);

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
});

test('filters: German date input fills the ISO date the server reads; phones get a drawer', async ({
  page,
}) => {
  await openPath(page, '/styleguide/pages/list');
  const phone = isPhone(page);
  const filterButton = page.getByRole('button', { name: /^Filter/ });
  if (phone) {
    await expect(filterButton).toBeVisible();
    await filterButton.click();
    await expect(page.getByRole('dialog', { name: 'Filter' })).toBeVisible();
  } else {
    await expect(filterButton).toBeHidden();
  }
  const scope = phone ? page.getByRole('dialog', { name: 'Filter' }) : page;
  await scope.getByLabel('Von').fill('01.12.2026');
  await expect(scope.locator('input[name="from"]')).toHaveValue('2026-12-01');
  await scope.getByLabel('Bis').fill('31.2.2026');
  await expect(scope.getByText('Bitte als TT.MM.JJJJ eingeben.')).toBeVisible();
  await expect(scope.locator('input[name="to"]')).toHaveValue('');
  if (phone) {
    expect(await seriousViolations(page)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(filterButton).toBeFocused();
  }
});

test('the empty list explains itself', async ({ page }) => {
  await openPath(page, '/styleguide/pages/list-empty');
  await expect(page.getByText('Noch keine Rechnungen')).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
});

test('the dashboard shows animated money, dated activity and the master data hint', async ({
  page,
}) => {
  await openPath(page, '/styleguide/pages/dashboard');
  // AnimatedMoney also carries a hidden final value for assistive technology.
  await expect(page.getByText('23.645,00 €').first()).toBeVisible();
  // Invoices and corrections are counted apart (a correction is subtracted from the revenue, not added).
  await expect(page.getByText('9 Rechnungen, 1 Korrektur')).toBeVisible();
  // Events of the same minute share one time, equal ones one line.
  const first = page.getByTestId('activity').locator('> li').first();
  await expect(first).toContainText('3 × Festgeschrieben');
  await expect(first.locator('time')).toHaveCount(1);
  await expect(first.locator('time')).toHaveAttribute('datetime', /^2026-12-21T/);
  await expect(first.locator('time')).toHaveAttribute('title', /2026/);
  await expect(page.getByText('Die Stammdaten fehlen noch.')).toBeVisible();
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Rechnung hochladen' }),
  ).toBeVisible();
});

test('a new company sees its checklist, and no average made of nothing', async ({ page }) => {
  await openPath(page, '/styleguide/pages/dashboard-new');
  const list = page.getByTestId('onboarding-card');
  await expect(list).toContainText('1 von 4 erledigt');
  await expect(list.getByRole('listitem')).toHaveCount(5);
  await expect(list.getByRole('link', { name: 'Nummernkreis prüfen' })).toHaveAttribute(
    'href',
    '/settings/numbers',
  );
  // What the role cannot do is explained, not linked.
  await expect(list.getByRole('link', { name: 'Team einladen' })).toHaveCount(0);
  await expect(list).toContainText('Nur für die Rolle Inhaber:in.');
  await expect(page.getByTestId('processing-time')).toContainText('Noch zu wenig Daten');
});

test('the demo banner stays visible under the top bar while the page scrolls', async ({ page }) => {
  await openPath(page, '/styleguide/pages/demo-banner');
  const banner = page.getByTestId('demo-banner');
  const before = await banner.boundingBox();
  // A short table on a tall window would not scroll: make sure there is something to scroll.
  await page.evaluate(() => {
    document.body.style.minHeight = '3000px';
    document.querySelector('main')?.setAttribute('style', 'min-height: 3000px');
    window.scrollTo(0, 900);
  });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
  const bar = await page.locator('[data-app-header] header').boundingBox();
  const after = await banner.boundingBox();
  expect(after?.y).toBeCloseTo(before?.y ?? -1, 0);
  expect(after?.y).toBeGreaterThanOrEqual((bar?.y ?? 0) + (bar?.height ?? 0) - 1);
  // Nothing lies on top of it.
  expect(
    await banner.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + 24, r.y + r.height / 2));
    }),
  ).toBe(true);
  // One line on the phone.
  if (isPhone(page)) expect(after?.height).toBeLessThanOrEqual(48);
  const header = await page.locator('[data-app-header]').boundingBox();
  expect(
    await page.evaluate(() =>
      parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-height')),
    ),
  ).toBeCloseTo(header?.height ?? 0, 0);
});

test('the settings page has the same header as the other pages and a labelled form', async ({
  page,
}) => {
  await openPath(page, '/styleguide/pages/settings');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Stammdaten Ihres Unternehmens');
  // Every field has a visible label: axe checks the names, this checks the form is reachable by Tab.
  await page.keyboard.press('Tab');
  await expect(page.locator(':focus')).toBeVisible();
});

test('the demo start contacts nobody before the click, and the old demo addresses lead to it', async ({
  page,
}) => {
  const foreign: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).hostname !== '127.0.0.1') foreign.push(request.url());
  });
  await openPath(page, '/styleguide/pages/demo-start');
  await expect(page.getByRole('button', { name: 'Demo starten' })).toBeEnabled();
  await page.waitForLoadState('networkidle');
  expect(foreign).toEqual([]);

  for (const path of ['/demo/review/baeckerei', '/demo/upload']) {
    const response = await page.request.get(path, { maxRedirects: 0 });
    expect(response.status()).toBe(307);
    expect(response.headers()['location']).toBe('/demo');
  }
});
