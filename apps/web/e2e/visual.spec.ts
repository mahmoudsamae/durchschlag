import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import {
  check,
  fakePipeline,
  isMobile,
  openPath,
  openReview,
  openXray,
  originalDrawn,
  SCREENSHOT_DIR,
  shot,
  THEMES,
  waitForPdf,
  waitForPdfIn,
} from './helpers';

// The one spec with motion (every other spec runs with reduced motion, playwright.config.ts): the
// animations that must actually play, and the screenshots for docs/screenshots (UPDATE_SCREENSHOTS=1).

test.use({ reducedMotion: 'no-preference' });

test.describe('motion', () => {
  test('the theme toggle reveals the new theme with a View Transition', async ({ page }) => {
    await openPath(page, '/');
    await page.evaluate(() => {
      const original = document.startViewTransition.bind(document);
      (window as unknown as { vt: number }).vt = 0;
      document.startViewTransition = ((cb?: () => void) => {
        (window as unknown as { vt: number }).vt += 1;
        return original(cb);
      }) as typeof document.startViewTransition;
    });
    await page.getByRole('button', { name: 'Dunkle Darstellung' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await page.evaluate(() => (window as unknown as { vt: number }).vt)).toBe(1);
  });

  test('the seal stamps in: it starts large and settles', async ({ page }) => {
    await openReview(page);
    await fakePipeline(page, 'pass');
    // Record the seal's transform on every frame from the moment it appears, so a busy machine cannot make
    // the test look only after the 520 ms stamp-in is over.
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { sealFrames: string[] }).sealFrames = seen;
      const started = performance.now();
      const sample = () => {
        const seal = document.querySelector('[data-testid="verdict"] svg[role="img"]');
        if (seal) seen.push(getComputedStyle(seal).transform);
        if (performance.now() - started < 10_000) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await check(page);
    const seal = page.getByRole('img', { name: 'GEPRÜFT, EN 16931' });
    // May be the first server action of a fresh server (cold), see review.spec.ts.
    await expect(seal).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => seal.evaluate((el) => el.getAnimations().length)).toBe(0);
    const frames = await page.evaluate(
      () => (window as unknown as { sealFrames: string[] }).sealFrames,
    );
    expect(new Set(frames).size).toBeGreaterThan(2);
    // It ends where it rests without motion: rotated by -8 degrees, scale 1.
    const settled = await seal.evaluate((el) => getComputedStyle(el).transform);
    expect(frames.at(-1)).toBe(settled);
  });

  test('a flagged field sweeps only while it is on screen, with transform only', async ({
    page,
  }) => {
    test.skip(isMobile(page), 'the flagged field is on screen at once on phones');
    await openReview(page);
    // Every flagged field has a frame. The observer reports asynchronously, so wait until every frame's
    // data-inview matches whether it is on screen; then the ones below the fold must be paused.
    const frames = page.locator('[class*="aiFrame"]');
    await expect(frames.first()).toBeAttached();
    const read = () =>
      frames.evaluateAll((all) =>
        all.map((frame) => {
          const animation = frame
            .getAnimations({ subtree: true })
            .find((a) => (a as CSSAnimation).animationName.endsWith('ai-sweep')); // CSS modules prefix the name
          const box = frame.getBoundingClientRect();
          return {
            onScreen: box.top < window.innerHeight && box.bottom > 0,
            inview: frame.hasAttribute('data-inview'),
            playState: animation?.playState,
          };
        }),
      );
    await expect.poll(async () => (await read()).every((s) => s.inview === s.onScreen)).toBe(true);
    const states = await read();
    expect(states.some((s) => s.onScreen)).toBe(true);
    expect(states.some((s) => !s.onScreen)).toBe(true);
    expect(states.filter((s) => !s.onScreen).every((s) => s.playState === 'paused')).toBe(true);
    // On screen: running, or already done after its two sweeps.
    expect(states.filter((s) => s.onScreen).every((s) => s.playState !== 'paused')).toBe(true);
  });
});

test.describe('screenshots', () => {
  test.skip(
    !process.env['UPDATE_SCREENSHOTS'],
    'set UPDATE_SCREENSHOTS=1 to refresh docs/screenshots',
  );

  for (const theme of THEMES) {
    test(`review ${theme}`, async ({ page }, info) => {
      await openReview(page, 'baeckerei', theme);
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
      await openReview(page, 'baeckerei', theme);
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
      test(`seal ${outcome} ${theme}`, async ({ page }, info) => {
        await openReview(page, 'baeckerei', theme);
        await fakePipeline(page, outcome);
        // Desktop shows the original beside the result: draw it before the shot.
        if (!isMobile(page)) await waitForPdf(page);
        await check(page);
        const verdict = page.getByTestId('verdict');
        const seal = verdict.getByRole('img');
        await expect(seal).toBeVisible();
        // Let the seal settle (the stamp-in and the ripple) before the shot.
        await expect.poll(() => seal.evaluate((el) => el.getAnimations().length)).toBe(0);
        const name = outcome === 'pass' ? 'approved' : 'rejected';
        await shot(page, `review-seal-${name}-${theme}-${info.project.name}.jpg`, verdict);
      });
    }

    test(`state track ${theme}`, async ({ page }, info) => {
      await openReview(page, 'baeckerei', theme);
      // After a rejection: the reviewed station done, the sheet on the red branch.
      await fakePipeline(page, 'reject');
      await check(page);
      const track = page.getByTestId('state-track');
      await expect(track).toHaveAttribute('data-state', 'validation_failed');
      await shot(page, `review-track-${theme}-${info.project.name}.jpg`, track);
    });

    test(`command palette ${theme}`, async ({ page }, info) => {
      await openReview(page, 'baeckerei', theme);
      await page.getByRole('button', { name: 'Suchen oder Befehl' }).click();
      const palette = page.getByRole('dialog', { name: 'Befehle' });
      await expect(palette).toBeVisible();
      await page.keyboard.press('ArrowDown');
      await originalDrawn(page);
      await page.screenshot({
        path: join(SCREENSHOT_DIR, `palette-${theme}-${info.project.name}.jpg`),
        type: 'jpeg',
        quality: 85,
        animations: 'disabled',
      });
    });

    test(`styleguide ${theme}`, async ({ page }, info) => {
      await openPath(page, '/styleguide', theme, 'de');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, `styleguide-${theme}-${info.project.name}.jpg`),
        type: 'jpeg',
        quality: 85,
        fullPage: true,
        animations: 'disabled',
      });
    });
  }
});
