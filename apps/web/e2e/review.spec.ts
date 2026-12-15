import { join } from 'node:path';

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// Review screen with demo data (/demo/review/[id]): live checks, field <-> original link, "Warum?" notes,
// keyboard flow, accessibility. Runs in the desktop and the mobile project.

const THEMES = ['light', 'dark'] as const;
const SCREENSHOT_DIR = join(import.meta.dirname, '..', '..', '..', 'docs', 'screenshots');

async function open(page: Page, id = 'baeckerei', theme = 'light', locale = 'de'): Promise<void> {
  await page.context().addCookies([
    { name: 'theme', value: theme, domain: '127.0.0.1', path: '/' },
    { name: 'locale', value: locale, domain: '127.0.0.1', path: '/' },
  ]);
  await page.goto(`/demo/review/${id}`);
  await page.evaluate(() => document.fonts.ready);
}

/** Picks what the fake pipeline answers to "Prüfen" (the test server runs with DURCHSCHLAG_FAKE_PIPELINE=1). */
async function fakePipeline(page: Page, outcome: 'pass' | 'reject' | 'down'): Promise<void> {
  await page
    .context()
    .addCookies([
      { name: 'durchschlag-fake-pipeline', value: outcome, domain: '127.0.0.1', path: '/' },
    ]);
}

const check = (page: Page) => page.getByRole('button', { name: /^Prüfen/ }).click();

/** A computed total: the digits run to the value (display only), screen readers get it at once. */
async function expectTotal(page: Page, key: string, text: string): Promise<void> {
  const cell = page.getByTestId(`computed-${key}`);
  await expect(cell.locator('.visually-hidden')).toHaveText(text);
  await expect(cell.locator('[aria-hidden="true"]')).toHaveText(text);
}

const isMobile = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 1024;

/** On the phone layout the original lives in its own tab. */
async function showOriginal(page: Page): Promise<void> {
  if (isMobile(page)) await page.getByRole('tab', { name: 'Original' }).click();
}

async function waitForPdf(page: Page): Promise<void> {
  await expect(page.locator('[data-path]').first()).toBeAttached({ timeout: 30_000 });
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

test('is not indexed and unknown demos are a 404', async ({ page }) => {
  await open(page);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  const res = await page.goto('/demo/review/unbekannt');
  expect(res?.status()).toBe(404);
});

test('the page never scrolls sideways, in either tab', async ({ page }) => {
  // Three demos, each with its PDF drawn: slower than one page.
  test.setTimeout(60_000);
  for (const id of ['baeckerei', 'fliesen', 'grafikbuero']) {
    await open(page, id);
    const overflow = () =>
      page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(await overflow(), id).toBeLessThanOrEqual(0);
    await showOriginal(page);
    await waitForPdf(page);
    expect(await overflow(), id).toBeLessThanOrEqual(0);
  }
});

test('changing a quantity updates the totals live', async ({ page }) => {
  await open(page);
  await expectTotal(page, 'lineTotal', '235,00 €');
  await page.locator('#f-lines-1-quantity').fill('51');
  await expectTotal(page, 'lineTotal', '236,20 €');
  await expectTotal(page, 'payable', '257,58 €');
});

test('shows the one-cent difference to the original calmly, with both values', async ({ page }) => {
  await open(page);
  const note = page.getByTestId('mismatch');
  await expect(note).toContainText(
    'Gesamt brutto: Auf dem Original stehen 256,31 €, berechnet sind 256,30 €.',
  );
  // The printed amount stays as printed: we never "fix" it.
  await expect(page.locator('#f-printed-taxInclusive')).toHaveValue('256,31');
  await expect(page.getByTestId('check-summary')).toHaveText('Keine Fehler gefunden.');
});

test('a broken sum gets a red-pen BR-CO note, and "Zum Feld" focuses the field', async ({
  page,
}) => {
  await open(page);
  await page.locator('#f-printed-taxInclusive').fill('999,00');
  const finding = page.locator('li').filter({ hasText: 'BR-CO-15' });
  await expect(finding).toBeVisible();
  await expect(finding).toContainText('Der Gesamtbetrag mit USt (BT-112)');
  await expect(page.locator('#f-printed-taxInclusive')).toHaveAttribute('aria-invalid', 'true');
  await page.locator('#f-buyer-name').focus();
  await finding.getByRole('button', { name: 'Zum Feld' }).click();
  await expect(page.locator('#f-printed-taxInclusive')).toBeFocused();
});

test('a VAT id without country prefix gets BR-CO-09 on the field', async ({ page }) => {
  await open(page);
  await page.locator('#f-buyer-vatId').fill('987654328');
  await expect(page.locator('#f-buyer-vatId-error')).toContainText('BR-CO-09');
});

test('"Warum?" opens a note with norm, official source, Stand and disclaimer', async ({ page }) => {
  await open(page);
  const why = page.getByRole('button', { name: 'Warum? Rechnungsdatum' });
  await expect(why).toHaveAttribute('aria-expanded', 'false');
  await why.click();
  await expect(why).toHaveAttribute('aria-expanded', 'true');
  const note = page.locator('[data-note="issue-date"]');
  await expect(note).toContainText('Ausstellungsdatum');
  await expect(note).toContainText('Stand: 15.12.2026');
  await expect(note).toContainText('Allgemeine Information, keine Rechts- oder Steuerberatung.');
  const link = note.getByRole('link', { name: '§ 14 Abs. 4 Satz 1 Nr. 3 UStG' });
  await expect(link).toHaveAttribute(
    'href',
    'https://www.gesetze-im-internet.de/ustg_1980/__14.html',
  );
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
});

test('the reverse-charge demo explains the required wording', async ({ page }) => {
  await open(page, 'fliesen');
  await page.getByRole('button', { name: 'Warum? Hinweis auf der Rechnung' }).click();
  await expect(page.locator('[data-note="reverse-charge"]')).toContainText(
    '„Steuerschuldnerschaft des Leistungsempfängers“',
  );
});

test('the Kleinunternehmer demo explains the e-invoice exemption', async ({ page }) => {
  await open(page, 'grafikbuero');
  await page.getByRole('button', { name: 'Warum? Kleinunternehmer', exact: true }).click();
  const note = page.locator('[data-note="kleinunternehmer-einvoice"]');
  await expect(note).toContainText('sonstige Rechnung');
  await expect(note.getByRole('link', { name: '§ 34a Satz 4 UStDV' })).toHaveAttribute(
    'href',
    'https://www.gesetze-im-internet.de/ustdv_1980/__34a.html',
  );
});

test('low-confidence fields carry the marker label', async ({ page }) => {
  await open(page);
  const field = page.locator('#f-lines-1-quantity');
  await expect(field).toHaveAccessibleDescription('KI-gestützt erkannt · bitte prüfen');
  await expect(page.getByText('KI-gestützt erkannt · bitte prüfen')).toHaveCount(3);
});

test('focusing a field marks its place on the original; clicking the original focuses the field', async ({
  page,
}) => {
  test.skip(isMobile(page), 'side by side only on desktop');
  await open(page);
  await waitForPdf(page);
  await page.locator('#f-lines-1-quantity').focus();
  await expect(page.locator('[data-path="lines[1].quantity"]')).toHaveAttribute('data-active', '');
  await page.locator('[data-path="buyer.vatId"]').click();
  await expect(page.locator('#f-buyer-vatId')).toBeFocused();
});

/** Opens the X-ray fully with the keyboard and waits for the XML of the draft. */
async function openXray(page: Page): Promise<void> {
  await showOriginal(page);
  const slider = page.getByRole('slider', { name: 'Durchschlag: Papier und XML' });
  await slider.focus();
  await page.keyboard.press('Home');
  await expect(page.getByTestId('xray-xml')).toContainText('urn:cen.eu:en16931:2017');
}

test('X-ray: the slider works with the keyboard and reveals the XML', async ({ page }) => {
  await open(page);
  await showOriginal(page);
  const slider = page.getByRole('slider', { name: 'Durchschlag: Papier und XML' });
  const xml = page.getByTestId('xray-xml');
  await expect(slider).toHaveAttribute('aria-valuenow', '100');
  await expect(slider).toHaveAttribute('aria-valuetext', '0 % XML sichtbar');
  await expect(xml).toBeHidden();
  await slider.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(slider).toHaveAttribute('aria-valuenow', '95');
  await page.keyboard.press('PageDown');
  await page.keyboard.press('PageDown');
  await expect(slider).toHaveAttribute('aria-valuenow', '45');
  await expect(slider).toHaveAttribute('aria-valuetext', '55 % XML sichtbar');
  await expect(xml).toBeVisible();
  await expect(xml).toContainText('<ram:ID>ENTWURF</ram:ID>');
  await page.keyboard.press('Home');
  await expect(slider).toHaveAttribute('aria-valuenow', '0');
  await page.keyboard.press('End');
  await expect(slider).toHaveAttribute('aria-valuenow', '100');
  await expect(xml).toBeHidden();
});

test('X-ray: a field lights up its XML element with the BT, and the XML follows edits', async ({
  page,
}) => {
  await open(page);
  await openXray(page);
  const line = page.locator('[data-xml-path~="lines[1].quantity"]');
  if (isMobile(page)) await page.getByRole('tab', { name: 'Felder' }).click();
  await page.locator('#f-lines-1-quantity').fill('51');
  if (isMobile(page)) await showOriginal(page);
  await expect(line).toContainText('>51</ram:BilledQuantity>');
  await expect(line).toContainText('BT-129');
  if (!isMobile(page)) {
    await page.locator('#f-buyer-vatId').focus();
    await expect(page.locator('[data-xml-path~="buyer.vatId"]')).toHaveAttribute('data-active', '');
    await page.locator('#f-lines-1-quantity').focus();
    await expect(line).toHaveAttribute('data-active', '');
  }
});

test('X-ray: clicking or hovering an XML element links back to its field', async ({ page }) => {
  await open(page);
  await openXray(page);
  const vatLine = page.locator('[data-xml-path~="buyer.vatId"]');
  if (!isMobile(page)) {
    await page.locator('[data-xml-path~="buyer.name"]').hover();
    await expect(
      page.locator('#f-buyer-name').locator('xpath=ancestor::div[contains(@class, "linked")]'),
    ).toHaveCount(1);
  }
  await vatLine.click();
  await expect(page.locator('#f-buyer-vatId')).toBeFocused();
});

test('dates: German form, leap years and invalid dates, ISO in the XML without a shifted day', async ({
  page,
}) => {
  await open(page);
  const issue = page.locator('#f-issueDate');
  await expect(issue).toHaveValue('14.12.2026');
  await expect(issue).toHaveAttribute('type', 'text');

  await issue.fill('29.02.2025');
  await expect(issue).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#f-issueDate-error')).toContainText(
    'Bitte ein gültiges Datum eingeben, zum Beispiel 14.12.2026.',
  );

  // The night the clocks change in Berlin: the day must stay the day.
  await issue.fill('29.03.2026');
  await expect(issue).not.toHaveAttribute('aria-invalid', 'true');
  await openXray(page);
  await expect(page.locator('[data-xml-path~="issueDate"]')).toContainText('>20260329<');
  if (isMobile(page)) await page.getByRole('tab', { name: 'Felder' }).click();
  await issue.fill('29.02.2024');
  if (isMobile(page)) await showOriginal(page);
  await expect(page.locator('[data-xml-path~="issueDate"]')).toContainText('>20240229<');
});

test('dates: English shows day first', async ({ page }) => {
  await open(page, 'baeckerei', 'light', 'en');
  await expect(page.locator('#f-issueDate')).toHaveValue('14/12/2026');
  await page.locator('#f-issueDate').fill('31/04/2026');
  await expect(page.locator('#f-issueDate-error')).toContainText('Please enter a valid date');
});

test('mobile: tabs switch between original and fields', async ({ page }) => {
  test.skip(!isMobile(page), 'tabs only on narrow screens');
  await open(page);
  await expect(page.getByRole('tab', { name: 'Felder' })).toHaveAttribute('aria-selected', 'true');
  await showOriginal(page);
  await waitForPdf(page);
  await expect(page.getByRole('img', { name: /Original-Rechnung, Seite 1 von 1/ })).toBeVisible();
  await page.locator('[data-path="buyer.vatId"]').click();
  await expect(page.getByRole('tab', { name: 'Felder' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#f-buyer-vatId')).toBeFocused();
});

test('keyboard: Enter moves to the next field, Ctrl+Enter checks', async ({ page }) => {
  await open(page);
  await page.locator('#f-buyer-postalCode').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#f-buyer-city')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('#f-buyer-country')).toBeFocused();
  await fakePipeline(page, 'pass');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('heading', { name: 'Prüfergebnis' })).toBeFocused();
  await expect(page.getByTestId('announcement')).toHaveText(
    'KoSIT und Mustang haben die Rechnung als EN 16931 angenommen.',
  );
});

test('stamp: a passing check lands the blue GEPRÜFT stamp', async ({ page }) => {
  await open(page);
  await fakePipeline(page, 'pass');
  await check(page);
  await expect(page.getByTestId('verdict')).toHaveAttribute('data-status', 'passed');
  await expect(page.getByRole('img', { name: 'GEPRÜFT, EN 16931' })).toBeVisible();
});

test('stamp: a rejection lands ABGELEHNT with the first rule and red-pen notes', async ({
  page,
}) => {
  await open(page);
  await fakePipeline(page, 'reject');
  await check(page);
  await expect(page.getByRole('img', { name: 'ABGELEHNT, BR-CO-10' })).toBeVisible();
  await expect(page.getByRole('img', { name: /GEPRÜFT/ })).toHaveCount(0);
  // The line under the stamp does not repeat the rule; the live region still names it for screen readers.
  await expect(page.getByTestId('verdict')).not.toContainText('ABGELEHNT BR-CO-10');
  await expect(page.getByTestId('announcement')).toHaveText(/^ABGELEHNT BR-CO-10. /);

  const findings = page.getByTestId('verdict-findings');
  // A rule core knows: core's plain German, rule id kept, KoSIT's wording gone.
  const known = findings.locator('li').filter({ hasText: 'BR-CO-10' });
  await expect(known).toContainText(
    'Die Summe der Positionsbeträge (BT-106) stimmt nicht mit den einzelnen Positionen überein.',
  );
  await expect(findings).not.toContainText('Sum of Invoice line net amount');
  await known.getByRole('button', { name: 'Zum Feld' }).click();
  await expect(page.locator('#f-printed-lineTotal')).toBeFocused();
  // A rule core does not know: the validator's words, marked as technical.
  await expect(findings.locator('li').filter({ hasText: 'PEPPOL-EN16931-R001' })).toContainText(
    'Technische Meldung des Prüfprogramms: [PEPPOL-EN16931-R001]-Business process MUST be provided.',
  );
});

test('stamp: the English UI shows core rules in English', async ({ page }) => {
  await open(page, 'baeckerei', 'light', 'en');
  await fakePipeline(page, 'reject');
  await page.getByRole('button', { name: /^Check/ }).click();
  await expect(page.getByRole('img', { name: 'REJECTED, BR-CO-10' })).toBeVisible();
  const findings = page.getByTestId('verdict-findings');
  await expect(findings).toContainText(
    'The sum of line net amounts (BT-106) does not match the lines.',
  );
  await expect(findings).toContainText('Technical message from the validator:');
});

test('stamp: our own rules reject a broken sum before any service, with "Zum Feld"', async ({
  page,
}) => {
  // No fake outcome: the server's own checks answer, so this runs the real code path without services.
  await open(page);
  await page.locator('#f-printed-taxInclusive').fill('999,00');
  await check(page);
  await expect(page.getByRole('img', { name: 'ABGELEHNT, BR-CO-15' })).toBeVisible();
  const findings = page.getByTestId('verdict-findings');
  await expect(findings).toContainText('BR-CO-15');
  await findings.getByRole('button', { name: 'Zum Feld' }).first().click();
  await expect(page.locator('#f-printed-taxInclusive')).toBeFocused();
});

test('stamp: unreachable services get a calm message and never a stamp', async ({ page }) => {
  await open(page);
  await fakePipeline(page, 'down');
  await check(page);
  await expect(page.getByTestId('verdict')).toContainText(
    'Die Prüfdienste sind gerade nicht erreichbar.',
  );
  await expect(page.getByTestId('verdict').getByRole('img')).toHaveCount(0);
});

test('stamp: a verdict does not outlive an edit', async ({ page }) => {
  await open(page);
  await fakePipeline(page, 'reject');
  await check(page);
  await expect(page.getByTestId('verdict')).toBeVisible();
  await page.locator('#f-buyer-city').fill('Musterhausen');
  await expect(page.getByTestId('verdict')).toHaveCount(0);
});

test('PDF.js and its worker come from our own origin', async ({ page }) => {
  const external: string[] = [];
  const worker: string[] = [];
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.hostname !== '127.0.0.1') external.push(req.url());
    if (url.pathname.includes('pdf.worker')) worker.push(url.pathname);
  });
  await open(page);
  await showOriginal(page);
  await waitForPdf(page);
  expect(external).toEqual([]);
  expect(worker).toEqual(['/pdfjs/pdf.worker.min.mjs']);
});

for (const theme of THEMES) {
  test(`passes axe (${theme})`, async ({ page }) => {
    await open(page, 'baeckerei', theme);
    await showOriginal(page);
    await waitForPdf(page);
    expect(await seriousViolations(page)).toEqual([]);
  });

  test(`passes axe with the X-ray half open (${theme})`, async ({ page }) => {
    await open(page, 'baeckerei', theme);
    await openXray(page);
    await page.keyboard.press('PageUp');
    await page.keyboard.press('PageUp');
    // A highlighted element and its BT badge are part of the scan (desktop: the field is beside the original).
    if (!isMobile(page)) await page.locator('#f-lines-1-quantity').focus();
    await expect(page.getByTestId('xray-xml')).toContainText('BT-129');
    expect(await seriousViolations(page)).toEqual([]);
  });

  for (const outcome of ['pass', 'reject'] as const) {
    test(`passes axe with the ${outcome} stamp (${theme})`, async ({ page }) => {
      await open(page, 'baeckerei', theme);
      await fakePipeline(page, outcome);
      await check(page);
      await expect(page.getByTestId('verdict').getByRole('img')).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });
  }

  test(`passes axe with errors and an open note (${theme})`, async ({ page }) => {
    await open(page, 'fliesen', theme);
    await page.locator('#f-buyer-vatId').fill('');
    await page.getByRole('button', { name: 'Warum? USt-IdNr.', exact: true }).click();
    await expect(page.locator('li').filter({ hasText: 'BR-AE-02' })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });
}

test.describe('screenshots', () => {
  test.skip(
    !process.env['UPDATE_SCREENSHOTS'],
    'set UPDATE_SCREENSHOTS=1 to refresh docs/screenshots',
  );

  for (const theme of THEMES) {
    test(`review ${theme}`, async ({ page }, info) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await open(page, 'baeckerei', theme);
      // Desktop: show the marker link on the original by focusing a low-confidence field. Mobile shows the
      // fields tab, where the original is not drawn until its tab opens.
      if (!isMobile(page)) {
        await waitForPdf(page);
        await page.locator('#f-lines-1-quantity').focus();
      }
      await originalDrawn(page);
      await page.evaluate(() => {
        window.scrollTo(0, 0);
      });
      await page.screenshot({
        path: join(SCREENSHOT_DIR, `review-${theme}-${info.project.name}.jpg`),
        type: 'jpeg',
        quality: 85,
        animations: 'disabled',
      });
    });

    test(`x-ray at 50 % ${theme}`, async ({ page }, info) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await open(page, 'baeckerei', theme);
      await waitForPdfIn(page);
      await openXray(page);
      await page.keyboard.press('PageUp');
      await page.keyboard.press('PageUp');
      await expect(
        page.getByRole('slider', { name: 'Durchschlag: Papier und XML' }),
      ).toHaveAttribute('aria-valuenow', '50');
      if (!isMobile(page)) await page.locator('#f-lines-1-quantity').focus();
      await page.locator('[data-xml-path~="lines[1].quantity"]').evaluate((el) => {
        el.scrollIntoView({ block: 'center' });
      });
      await shot(
        page,
        `review-xray-${theme}-${info.project.name}.jpg`,
        page.getByTestId('xray-xml'),
      );
    });

    for (const outcome of ['pass', 'reject'] as const) {
      test(`stamp ${outcome} ${theme}`, async ({ page }, info) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await open(page, 'baeckerei', theme);
        await fakePipeline(page, outcome);
        // Desktop shows the original beside the result: draw it before the shot.
        if (!isMobile(page)) await waitForPdf(page);
        await check(page);
        const verdict = page.getByTestId('verdict');
        await expect(verdict.getByRole('img')).toBeVisible();
        const name = outcome === 'pass' ? 'approved' : 'rejected';
        await shot(page, `review-stamp-${name}-${theme}-${info.project.name}.jpg`, verdict);
      });
    }

    test(`state track ${theme}`, async ({ page }, info) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await open(page, 'baeckerei', theme);
      // After a rejection: stamped stations, the reviewed station done, the sheet on the red branch.
      await fakePipeline(page, 'reject');
      await check(page);
      const track = page.getByTestId('state-track');
      await expect(track).toHaveAttribute('data-state', 'validation_failed');
      await shot(page, `review-track-${theme}-${info.project.name}.jpg`, track);
    });
  }
});

/** The original is drawn (on the phone layout: in its tab). */
async function waitForPdfIn(page: Page): Promise<void> {
  await showOriginal(page);
  await waitForPdf(page);
}

/** Never photograph a loading original: wait until it is drawn wherever it is on screen. */
async function originalDrawn(page: Page): Promise<void> {
  if (await page.getByRole('region', { name: 'Original' }).isVisible()) await waitForPdf(page);
  await expect(page.getByText('Das Original wird geladen.')).toBeHidden({ timeout: 30_000 });
}

/** A viewport screenshot with `focus` scrolled into the middle of the screen, the original fully drawn. */
async function shot(page: Page, file: string, focus: ReturnType<Page['locator']>): Promise<void> {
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

test('the command palette checks the invoice', async ({ page }) => {
  await open(page);
  await fakePipeline(page, 'pass');
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog', { name: 'Befehle' }).getByRole('combobox').fill('rechnung prüfen');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('img', { name: 'GEPRÜFT, EN 16931' })).toBeVisible();
});

test('a verdict shows a toast, and screen readers hear it once (the live region)', async ({
  page,
}) => {
  await open(page);
  await fakePipeline(page, 'pass');
  await check(page);
  await expect(page.getByText('Geprüft: EN 16931 angenommen.')).toBeVisible();
  await expect(page.getByTestId('announcement')).toHaveText(
    'KoSIT und Mustang haben die Rechnung als EN 16931 angenommen.',
  );
  // Radix announces toasts through its own status node; the silent toast must not be in it.
  const statuses = await page.getByRole('status').allTextContents();
  expect(statuses.filter((s) => s.includes('Geprüft: EN 16931'))).toEqual([]);
});

test('with reduced motion the seal is there at once, without movement', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await fakePipeline(page, 'reject');
  await check(page);
  const seal = page.getByRole('img', { name: 'ABGELEHNT, BR-CO-10' });
  await expect(seal).toBeVisible();
  const samples = await seal.evaluate(async (el) => {
    const seen: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const style = getComputedStyle(el);
      seen.push(`${style.opacity} ${style.transform}`);
      await new Promise((r) => setTimeout(r, 25));
    }
    return seen;
  });
  expect(new Set(samples).size).toBe(1);
  expect(samples[0]?.startsWith('1 ')).toBe(true);
  await expect(page.locator('[data-testid="verdict"] [aria-hidden="true"]')).toHaveCount(0);
});
