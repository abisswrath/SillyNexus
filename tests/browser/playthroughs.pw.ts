import { test, expect } from '@playwright/test';
import {
  APP, closeSettings, decodedImages, finishReply, lockStory, openGallery, openLibrary, openSettings, png, reloadAndUnlock, requests, scanServer, setup, storyCard, unlockStory,
} from './support.ts';

for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 360, height: 800 }]] as const) {
  test(`${name}: several playthroughs live in one protected story and never mix`, async ({ browser }, info) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', reducedMotion: 'reduce', baseURL: APP });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const prose = page.locator('.turn .prose');
    const dialog = page.getByRole('dialog', { name: 'Playthroughs', exact: true });
    const runs = dialog.getByTestId('playthrough');
    const header = page.getByRole('button', { name: /^Playthroughs: / });
    const say = async (text: string) => {
      await page.locator('#draft').fill(text);
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await finishReply(page);
      await expect(page.locator('.turn')).toContainText([text]);
    };
    try {
      const { title } = await setup(page, `runs ${name}`, { opening: 'The lamp is lit.' });
      await openGallery(page);
      const gallery = page.locator('section[aria-labelledby="g-bg"]');
      await gallery.locator('input[type="file"][multiple]').setInputFiles({ name: 'Harbour.png', mimeType: 'image/png', buffer: png(61) });
      await expect.poll(() => decodedImages(gallery.locator('.bg-tile'))).toBe(1);
      await page.keyboard.press('Escape');
      await say('FIRSTROAD I walk north.');
      await expect(header).toHaveCount(0);

      // A new run starts at the opening, and the other one waits.
      await openSettings(page);
      await page.getByRole('button', { name: 'Playthroughs…', exact: true }).click();
      await expect(runs).toHaveCount(1);
      await dialog.getByRole('button', { name: 'New playthrough…', exact: true }).click();
      const fresh = page.getByRole('dialog', { name: 'New playthrough', exact: true });
      await fresh.getByLabel('Name', { exact: true }).fill('Night road');
      await page.screenshot({ path: info.outputPath(`playthrough-new-${name}.png`) });
      await fresh.getByRole('button', { name: 'Start playthrough', exact: true }).click();
      await expect(prose).toHaveText(['The lamp is lit.']);
      await expect(page.locator('.reader-title')).toHaveText(title);
      await expect(header).toHaveAccessibleName('Playthroughs: Night road');
      await say('SECONDROAD I walk south.');
      expect(JSON.stringify((await requests(page)).filter((r) => JSON.stringify(r).includes('SECONDROAD')))).not.toContain('FIRSTROAD');

      await header.click();
      await expect(runs).toHaveCount(2);
      await expect(runs.filter({ hasText: 'Night road' })).toContainText('Playing now');
      expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`playthrough-list-${name}.png`) });
      await dialog.getByRole('button', { name: 'Play “Playthrough 1”', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.locator('.turn')).toContainText(['The lamp is lit.', 'FIRSTROAD']);
      await expect(page.locator('.narrative')).not.toContainText('SECONDROAD');
      await page.screenshot({ path: info.outputPath(`playthrough-reader-${name}.png`) });

      // Everything survives a reload, encrypted.
      await reloadAndUnlock(page, title);
      await expect(header).toHaveAccessibleName('Playthroughs: Playthrough 1');
      expect((await scanServer(page, ['FIRSTROAD', 'SECONDROAD', 'Night road'])).found).toEqual({});

      // Branching from a message adds a run to this story instead of another story, without asking the model.
      const before = (await requests(page)).length;
      await page.getByRole('article', { name: 'Turn 1', exact: true }).press('Enter');
      await page.getByRole('button', { name: 'New playthrough from here' }).click();
      await expect(header).toHaveAccessibleName('Playthroughs: From turn 1');
      await expect(prose).toHaveCount(1);
      await openGallery(page);
      await expect.poll(() => decodedImages(gallery.locator('.bg-tile'))).toBe(1);
      await page.keyboard.press('Escape');
      await header.click();
      await dialog.getByRole('button', { name: 'Rename “From turn 1”', exact: true }).click();
      const rename = page.getByRole('dialog', { name: 'Rename playthrough', exact: true });
      await rename.getByLabel('Name', { exact: true }).fill('What if');
      await rename.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(runs.filter({ hasText: 'What if' })).toContainText('Playing now');
      await dialog.getByRole('button', { name: 'Delete “What if”', exact: true }).click();
      await page.getByRole('dialog', { name: 'Delete “What if”?', exact: true }).getByRole('button', { name: 'Delete playthrough', exact: true }).click();
      await expect(header).toHaveAccessibleName('Playthroughs: Playthrough 1');
      await expect(page.locator('.turn')).toContainText(['The lamp is lit.', 'FIRSTROAD']);
      expect(await requests(page)).toHaveLength(before);

      // A story imported twice moves in, and its separate copy leaves the library.
      await lockStory(page, title);
      await openLibrary(page);
      const twin = { format: 'sillynexus.story', version: 3, story: { title, premise: 'Synthetic.', opening: 'TWINROAD starts here.' } };
      await page.locator('[data-testid="import-drop"] input[type="file"]').setInputFiles({ name: 'twin.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(twin)) });
      const single = page.getByRole('dialog', { name: 'Import stories', exact: true });
      await expect(single.getByTestId('already-here')).toContainText('start a new playthrough');
      await single.getByLabel('No password', { exact: false }).check();
      await single.getByRole('button', { name: 'Import story', exact: true }).click();
      await single.getByTestId('import-done').click();
      const local = page.getByTestId('local-story-list').locator('li').filter({ hasText: title });
      await expect(local).toHaveCount(1);
      await unlockStory(page, title);
      await header.click();
      await dialog.getByRole('button', { name: 'Bring in another story…', exact: true }).click();
      const bring = page.getByRole('dialog', { name: 'Bring in another story', exact: true });
      // Stories with the same title come first.
      await bring.getByRole('combobox').selectOption({ index: 1 });
      await page.screenshot({ path: info.outputPath(`playthrough-absorb-${name}.png`) });
      await bring.getByRole('button', { name: 'Move it here', exact: true }).click();
      await expect(runs).toHaveCount(3);
      await dialog.getByRole('button', { name: 'Play “Playthrough 3”', exact: true }).click();
      await expect(prose).toHaveText(['TWINROAD starts here.']);
      await lockStory(page, title);
      await expect(local).toHaveCount(0);
      await expect(storyCard(page, title)).toHaveCount(1);
      await unlockStory(page, title);
      await expect(prose).toHaveText(['TWINROAD starts here.']);
      await openSettings(page);
      await expect(page.getByRole('button', { name: 'Playthroughs (3)…', exact: true })).toBeVisible();
      await closeSettings(page);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
