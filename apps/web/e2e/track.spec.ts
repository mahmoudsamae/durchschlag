import { expect, test, type Page } from '@playwright/test';

// The state track: every state of the core machine on /styleguide, and the moves of the review demo.

async function open(page: Page, path: string): Promise<void> {
  await page.context().addCookies([
    { name: 'theme', value: 'light', domain: '127.0.0.1', path: '/' },
    { name: 'locale', value: 'de', domain: '127.0.0.1', path: '/' },
  ]);
  await page.goto(path);
}

/** state (and the state before it) -> the marked station or branch, and how many stations are stamped. */
const EXPECTED = [
  ['uploaded', '', 'Hochgeladen', 0],
  ['extracting', '', 'Wird erkannt', 1],
  ['extracted', '', 'Erkannt', 2],
  ['in_review', '', 'Zu prüfen', 3],
  ['reviewed', '', 'Bestätigt', 4],
  ['validated', '', 'Validiert', 5],
  ['finalized', '', 'Festgeschrieben', 6],
  ['sent', '', 'Versendet', 7],
  ['failed', '', 'Fehlgeschlagen', 2],
  ['validation_failed', '', 'Validierung fehlgeschlagen', 5],
  ['cancelled', '', 'Storniert', 7],
  ['failed', 'reviewed', 'Fehlgeschlagen', 5],
] as const;

test.describe('state track on /styleguide', () => {
  for (const [state, previous, label, done] of EXPECTED) {
    test(`${state}${previous ? ` after ${previous}` : ''}`, async ({ page }) => {
      await open(page, '/styleguide');
      const item = page
        .locator(`[data-track="${state}"]`)
        .filter(previous ? { hasText: `← ${previous}` } : { hasNotText: '←' });
      const track = item.getByTestId('state-track');
      await expect(track).toHaveAttribute('data-state', state);
      const current = track.locator('[aria-current="step"]');
      await expect(current).toHaveCount(1);
      await expect(current).toContainText(label);
      await expect(track.locator('[data-done]')).toHaveCount(done);
      // The sheet stands in the current place, and only there.
      await expect(track.getByTestId('track-sheet')).toHaveCount(1);
      await expect(current.getByTestId('track-sheet')).toHaveCount(1);
    });
  }
});

async function fakePipeline(page: Page, outcome: 'pass' | 'reject' | 'down'): Promise<void> {
  await page
    .context()
    .addCookies([
      { name: 'durchschlag-fake-pipeline', value: outcome, domain: '127.0.0.1', path: '/' },
    ]);
}

test('review: the sheet moves only along core transitions', async ({ page }) => {
  await open(page, '/styleguide/review/baeckerei');
  const track = page.getByTestId('state-track');
  const check = () => page.getByRole('button', { name: /^Prüfen/ }).click();
  await expect(track).toHaveAttribute('data-state', 'in_review');

  // Services down: reviewed -> failed (the reviewed branch), never a stamp.
  await fakePipeline(page, 'down');
  await check();
  await expect(track).toHaveAttribute('data-state', 'failed');
  await expect(track.locator('[aria-current="step"]')).toContainText('Fehlgeschlagen');
  await expect(track.locator('[data-station="reviewed"]')).toHaveAttribute('data-done', '');

  // Rejected: retry_validation -> reviewed -> validation_failed; an edit returns to review.
  await fakePipeline(page, 'reject');
  await check();
  await expect(track).toHaveAttribute('data-state', 'validation_failed');
  await page.locator('#f-buyer-city').fill('Musterhausen');
  await expect(track).toHaveAttribute('data-state', 'in_review');

  // Passed: validated, the draft locks and offers a fresh start.
  await fakePipeline(page, 'pass');
  await check();
  await expect(track).toHaveAttribute('data-state', 'validated');
  // One word per meaning: the human step is 'Bestätigt', only the official validation stamp says 'GEPRÜFT'.
  await expect(track.locator('[data-station="reviewed"]')).toContainText('Bestätigt');
  await expect(track).not.toContainText('Geprüft');
  await expect(page.getByRole('img', { name: 'GEPRÜFT, EN 16931' })).toBeVisible();
  await expect(page.getByTestId('draft-fields')).toHaveAttribute('disabled', '');
  await expect(page.locator('#f-buyer-city')).toBeDisabled();
  await page.getByRole('link', { name: 'Demo neu starten' }).click();
  await expect(track).toHaveAttribute('data-state', 'in_review');
  await expect(page.locator('#f-buyer-city')).toBeEnabled();
});
