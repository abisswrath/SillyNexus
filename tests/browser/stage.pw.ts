import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { PASSWORD, APP, decodedImages, openGallery, portraitPng, setup, signIn, unlockStory } from './support.ts';

const SHOTS = resolve('test-results', 'sn012-screens');

const artRatio = (page: Page, name: '--art-scene-ratio' | '--art-portrait-ratio') => page.evaluate((n) => {
  const v = getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const [a, b] = v.split('/').map(Number);
  return b ? a! / b : Number(v);
}, name);

/** The sharp scene composition fits whole inside the canvas at the shared 2:3 ratio, with an uncropped bottom-anchored sprite. */
async function expectSceneGeometry(page: Page) {
  const scene = await artRatio(page, '--art-scene-ratio');
  expect(scene).toBeCloseTo(2 / 3, 3);
  expect(await artRatio(page, '--art-portrait-ratio')).toBeCloseTo(3 / 4, 3);
  const win = (await page.getByTestId('scene-window').boundingBox())!;
  const sceneArea = page.locator('.scene-canvas');
  const canvas = (await sceneArea.boundingBox())!;
  const aperture = (await sceneArea.locator('.scene-viewport').boundingBox())!;
  expect(Math.abs(win.x + win.width / 2 - aperture.x - aperture.width / 2), 'art is centered in the aperture').toBeLessThan(1);
  expect(win.width / win.height).toBeCloseTo(scene, 2);
  expect(win.width).toBeLessThanOrEqual(canvas.width + 0.5);
  expect(win.height).toBeLessThanOrEqual(canvas.height + 0.5);
  expect(win.width >= aperture.width - 1 || win.height >= aperture.height - 1, 'fills the limiting width or height').toBe(true);
  const caption = sceneArea.locator('.scene-caption');
  if (await caption.isVisible()) expect(win.y + win.height).toBeLessThanOrEqual((await caption.boundingBox())!.y + 1);
  const composer = page.locator('.director');
  if (await composer.isVisible()) {
    expect(win.y + win.height, 'feet must stay above the opaque composer').toBeLessThanOrEqual((await composer.boundingBox())!.y + 1);
    const column = (await page.locator('.reading-column').boundingBox())!;
    for (const selector of ['.composer-toolbar', '.composer-line']) {
      const box = (await composer.locator(selector).boundingBox())!;
      expect(Math.abs(box.x + box.width / 2 - column.x - column.width / 2), selector).toBeLessThan(1);
    }
  }
  if (await page.evaluate(() => innerWidth >= 900)) {
    const text = (await page.locator('.reading-column').boundingBox())!;
    expect(win.x, 'the reading surface must not cover the sprite').toBeGreaterThanOrEqual(text.x + text.width - 1);
  }
  const css = await page.locator('figure.standin.on img').first().evaluate((img) => {
    const s = getComputedStyle(img);
    const box = img.getBoundingClientRect();
    const clipped: string[] = [];
    for (let el = img.parentElement; el && !el.classList.contains('scene-window'); el = el.parentElement) {
      const r = el.getBoundingClientRect();
      if (box.left < r.left - 0.5 || box.right > r.right + 0.5 || box.top < r.top - 0.5 || box.bottom > r.bottom + 0.5) clipped.push(el.className);
    }
    return { fit: s.objectFit, pos: s.objectPosition, bg: s.backgroundColor, bgImage: s.backgroundImage, clipped, w: box.width, h: box.height };
  });
  expect(css.fit).toBe('contain');
  expect(css.pos).toBe('50% 100%');
  expect(css.bg).toBe('rgba(0, 0, 0, 0)');
  expect(css.bgImage).toBe('none');
  expect(css.clipped).toEqual([]);
  expect(css.w).toBeCloseTo(win.width, 0);
  expect(css.h).toBeCloseTo(win.height, 0);
}

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['mobile', { width: 390, height: 844 }],
] as const) {
  test(`${name}: 2:3 scene stage and the phone scene viewer`, async ({ browser }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', baseURL: APP });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await setup(page, `stage ${name}`);
      await openGallery(page);
      const bgSection = page.locator('section[aria-labelledby="g-bg"]');
      const fgSection = page.locator('section[aria-labelledby="g-fg"]');
      await bgSection.locator('input[type="file"][multiple]').setInputFiles([{ name: 'Harbor Lights.png', mimeType: 'image/png', buffer: portraitPng(3, { width: 667 }) }]);
      const spriteWidth = name === 'desktop' ? 1000 : 667;
      await fgSection.locator('input[type="file"][multiple]').setInputFiles([{ name: 'Lantern Keeper.png', mimeType: 'image/png', buffer: portraitPng(9, { cutout: true, width: spriteWidth }) }]);
      await bgSection.getByRole('button', { name: 'Show now', exact: true }).click();
      await fgSection.getByRole('button', { name: 'Show now', exact: true }).click();
      await page.getByRole('button', { name: /^Close/ }).first().click();
      await expect(page.locator('.scene-window .bg-layer.on')).toHaveCount(1);
      await expect.poll(() => decodedImages(page.locator('figure.standin.on'))).toBe(1);
      await expect(page.locator('.scene-window .bg-layer.on')).toHaveCSS('background-size', 'cover');
      expect(await page.locator('figure.standin.on img').evaluate(img => [(img as HTMLImageElement).naturalWidth, (img as HTMLImageElement).naturalHeight])).toEqual([spriteWidth, 1000]);

      if (name === 'desktop') {
        const win = page.getByTestId('scene-window');
        await expect(win).toBeVisible();
        const box = (await win.boundingBox())!;
        await expectSceneGeometry(page);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await expect(page.locator('.scene-fill')).toHaveCount(1);
        await expect(page.locator('.scene-open')).toBeHidden();
        await page.screenshot({ path: `${SHOTS}/desktop-reader-scene.png`, animations: 'disabled' });
        await page.getByRole('button', { name: 'Expand input', exact: true }).click();
        await expectSceneGeometry(page);
        await page.getByRole('button', { name: 'Collapse input', exact: true }).click();
        await page.setViewportSize({ width: 1024, height: 768 });
        // The boxes are read one by one, and the app may still be fitting them to the new window.
        await expect(() => expectSceneGeometry(page)).toPass({ timeout: 10_000 });
        await page.setViewportSize(viewport);

        // Clicking the stage opens the gallery on the shown foreground.
        await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.1);
        await expect(page.getByRole('heading', { name: 'Foregrounds', exact: true })).toBeVisible();
        await expect(fgSection.getByText('On stage')).toBeVisible();
        await page.getByRole('button', { name: /^Close/ }).first().click();
      } else {
        const open = page.getByRole('button', { name: 'View scene', exact: true });
        await expect(open).toBeVisible();
        await expect(page.getByTestId('scene-viewer')).toHaveCount(0);
        await expect(open).toHaveAttribute('aria-pressed', 'false');
        await expectSceneGeometry(page);
        await expect(page.locator('.scene-fill .bg-layer.on')).toHaveCount(1);
        const before = await page.evaluate(() => document.documentElement.scrollHeight);
        await page.screenshot({ path: `${SHOTS}/mobile-reader.png`, animations: 'disabled' });

        // The button toggles scene mode in place; there is no modal viewer any more.
        await open.click();
        const toggle = page.getByRole('button', { name: 'Show story', exact: true });
        await expect(toggle).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('.director')).toBeHidden();
        await expect(page.getByTestId('scene-viewer')).toHaveCount(0);
        await expect.poll(() => decodedImages(page.locator('figure.standin.on'))).toBe(1);
        await expectSceneGeometry(page);
        await page.screenshot({ path: `${SHOTS}/mobile-view-scene.png`, animations: 'disabled' });

        await toggle.click();
        await expect(open).toHaveAttribute('aria-pressed', 'false');
        await open.click();
        await page.keyboard.press('Escape');
        await expect(open).toHaveAttribute('aria-pressed', 'false');
        expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(before);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test(`${name}: a legacy per-character expression story migrates into the flat foreground gallery`, async ({ browser }) => {
    test.setTimeout(150_000);
    const context = await browser.newContext({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', baseURL: APP });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const title = `Legacy expressions ${name}`;
    const images = [11, 12, 13].map((seed) => portraitPng(seed, { cutout: true }));
    const ids = images.map((b) => createHash('sha256').update(b).digest('hex'));
    const now = Date.now();
    const library = {
      version: 2,
      activeId: `s-expr-${name}`,
      stories: [{
        id: `s-expr-${name}`, title, engine: 'api', premise: 'Synthetic expressions premise.',
        turns: [{ kind: 'opening', narration: 'The lamp turns slowly.', source: 'author', createdAt: now - 2000 }],
        cast: [
          { name: 'Captain Odalys', role: 'Keeper', present: true, portrait: ids[0], expressions: { smile: ids[1], 'very angry': ids[2], empty: '' }, expression: 'smile' },
          { name: 'Brin', role: 'Boy', present: true, expressions: {}, expression: '' },
        ],
        scene: { foreground: 'Captain Odalys' },
        createdAt: now - 5000, updatedAt: now - 1000,
      }],
    };
    try {
      await page.goto('/');
      await page.evaluate(async ({ library, items }) => {
        localStorage.setItem('sillynexus.v1', JSON.stringify(library));
        await new Promise<void>((resolveDb, reject) => {
          const req = indexedDB.open('sillynexus-media', 1);
          req.onupgradeneeded = () => req.result.createObjectStore('media', { keyPath: 'id' });
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const tx = req.result.transaction('media', 'readwrite');
            for (const { id, bytes } of items) {
              const data = Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0));
              tx.objectStore('media').put({ id, blob: new Blob([data], { type: 'image/png' }), type: 'image/png', size: data.length });
            }
            tx.oncomplete = () => { req.result.close(); resolveDb(); };
            tx.onerror = () => reject(tx.error);
          };
        });
      }, { library, items: ids.map((id, i) => ({ id, bytes: images[i]!.toString('base64') })) });
      await signIn(page);

      await page.getByTestId('legacy-list').getByRole('button', { name: 'Protect…', exact: true }).click();
      const wizard = page.getByRole('dialog', { name: 'Protect existing stories', exact: true });
      await wizard.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await wizard.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
      await wizard.getByRole('button', { name: 'Protect 1 story', exact: true }).click();
      const report = page.getByRole('dialog', { name: 'Migration report', exact: true });
      await expect(report.getByTestId('migration-report')).toContainText('Protected and verified', { timeout: 30_000 });
      await report.getByRole('button', { name: 'Close', exact: true }).click();

      await unlockStory(page, title);
      await openGallery(page);
      const fgSection = page.locator('section[aria-labelledby="g-fg"]');
      await expect(page.locator('.g-char, .sprites')).toHaveCount(0);
      const tiles = fgSection.locator('li.tile');
      await expect(tiles).toHaveCount(2);
      for (const label of ['Captain Odalys - smile', 'Captain Odalys - very angry']) {
        await expect(fgSection.getByLabel(`Rename foreground ${label}`, { exact: true })).toBeVisible();
      }
      await expect(fgSection.getByLabel('Character for foreground Captain Odalys - smile')).toHaveValue('Captain Odalys');
      await expect.poll(() => decodedImages(fgSection)).      toBe(2);
      // The scene followed the expression that was showing.
      const shown = tiles.filter({ has: page.getByText('On stage') });
      await expect(shown).toHaveCount(1);
      await expect(shown.getByLabel('Rename foreground Captain Odalys - smile', { exact: true })).toBeVisible();
      await fgSection.screenshot({ path: `${SHOTS}/${name}-legacy-foregrounds.png`, animations: 'disabled' });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
