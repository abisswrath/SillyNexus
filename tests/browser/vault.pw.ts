import { test, expect } from '@playwright/test';
import {
  NEW_PASSWORD, PASSWORD, PREMISE, bodyHits, captureAppBodies, decodedImages, expectSaved, finishReply, lockStory, openGallery, openLibrary, png, requests,
  reloadAndUnlock, scanBrowser, scanServer, setup, signIn, storyAction, storyCard, syncNow, uniqueMarker, unlockStory, openNewStory, APP, PROVIDER } from './support.ts';

const viewports = [
  ['desktop', { width: 1440, height: 900 }],
  ['mobile', { width: 390, height: 844 }],
] as const;
const options = (name: string, viewport: { width: number; height: number }) =>
  ({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', baseURL: APP });

for (const [name, viewport] of viewports) {
  test(`${name}: protected lifecycle, wrong password, recovery key and storage scans`, async ({ browser }, testInfo) => {
    test.setTimeout(180_000);
    const context = await browser.newContext(options(name, viewport));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const bodies = captureAppBodies(page);
    const marker = uniqueMarker('STORY');
    const imageMarker = uniqueMarker('IMAGE');
    const image = png(91, imageMarker);
    const needles = [marker, imageMarker];
    try {
      const { title, recoveryKey } = await setup(page, `vault ${name}`, {
        premise: `${PREMISE} ${marker}`,
        opening: `The dome is silent. The chart margin reads ${marker}.`,
        recovery: true,
      });
      await expect(page.locator('.turn .prose').first()).toContainText(marker);
      await expect(page.locator('.save-indicator')).toBeVisible();

      await openGallery(page);
      const tiles = page.locator('section[aria-labelledby="g-bg"] .bg-tile');
      await page.locator('section[aria-labelledby="g-bg"] input[type="file"][multiple]').setInputFiles([{ name: 'Vault_Window.png', mimeType: 'image/png', buffer: image }]);
      await expect(page.getByLabel('Rename background vault window')).toBeVisible();
      await expect.poll(() => decodedImages(tiles)).toBe(1);
      await page.screenshot({ path: testInfo.outputPath(`${name}-gallery-open.png`), animations: 'disabled' });
      await page.getByRole('button', { name: /^Close/ }).first().click();
      await expectSaved(page);
      await page.screenshot({ path: testInfo.outputPath(`${name}-reader-saved.png`), animations: 'disabled' });

      // At rest: no readable story text or image bytes in this browser or on the server.
      const local = await scanBrowser(page, needles, [image]);
      expect(local.hits).toEqual([]);
      expect(Object.entries(local.records).some(([k, n]) => k.startsWith('idb:sillynexus-vault/') && n > 0)).toBe(true);
      await expect.poll(async () => { await syncNow(page); return (await scanServer(page, [title])).found.needle0?.length ?? 0; }, { timeout: 30_000 }).toBeGreaterThan(0);
      const server = await scanServer(page, needles, [image]);
      expect(server.files.length).toBeGreaterThan(0);
      expect(server.found).toEqual({});

      await lockStory(page, title);
      const card = storyCard(page, title);
      await expect(card).toContainText('Locked');
      await expect(card.locator('img')).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText(marker);
      await page.screenshot({ path: testInfo.outputPath(`${name}-library-locked.png`), animations: 'disabled', fullPage: true });
      expect((await scanBrowser(page, needles, [image])).hits).toEqual([]);

      const rejected = await unlockStory(page, title, 'not the right synthetic password', 'password', false);
      await expect(rejected.getByRole('alert')).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`${name}-unlock-rejected.png`), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await expect(rejected).toHaveCount(0);
      await expect(card.getByRole('button', { name: 'Unlock', exact: true })).toBeFocused();

      await unlockStory(page, title);
      await expect(page.locator('.turn .prose').first()).toContainText(marker);
      await openGallery(page);
      await expect(page.getByLabel('Rename background vault window')).toBeVisible();
      await expect.poll(() => decodedImages(tiles)).toBe(1);
      await page.getByRole('button', { name: /^Close/ }).first().click();

      await reloadAndUnlock(page, title, recoveryKey!, 'recovery');
      await expect(page.locator('.turn .prose').first()).toContainText(marker);
      expect((await scanBrowser(page, needles, [image])).hits).toEqual([]);
      expect(bodyHits(bodies, needles, [image])).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test(`${name}: change password, duplicate, delete and lock forgets the draft`, async ({ browser }) => {
    test.setTimeout(150_000);
    const context = await browser.newContext(options(name, viewport));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      const { title } = await setup(page, `manage ${name}`, { opening: 'A synthetic opening for password management.' });
      await page.locator('#draft').fill('Unsent synthetic draft');

      await openLibrary(page);
      await (await storyAction(storyCard(page, title), 'Change password')).click();
      const change = page.getByRole('dialog', { name: `Change password for “${title}”`, exact: true });
      await change.getByLabel('Current password', { exact: true }).fill(PASSWORD);
      await change.getByLabel('Password', { exact: true }).fill(NEW_PASSWORD);
      await change.getByLabel('Confirm password', { exact: true }).fill(NEW_PASSWORD);
      await change.getByRole('button', { name: 'Change password', exact: true }).click();
      await expect(change).toHaveCount(0);
      await expect(page.locator('.import-report')).toContainText('Password changed.');

      const copy = `${title} (copy)`;
      await (await storyAction(storyCard(page, title), 'Duplicate')).click();
      const dup = page.getByRole('dialog', { name: 'Duplicate story', exact: true });
      await dup.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await dup.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
      await dup.getByRole('button', { name: 'Duplicate', exact: true }).click();
      await expect(dup).toHaveCount(0);
      await expect(storyCard(page, copy)).toHaveCount(1);
      await storyCard(page, title).getByRole('button', { name: /^Return to / }).click();

      const current = (await page.locator('.reader-title').textContent())!;
      await lockStory(page, current);
      const rejected = await unlockStory(page, title, PASSWORD, 'password', false);
      await expect(rejected.getByRole('alert')).toBeVisible();
      await rejected.getByRole('button', { name: 'Cancel', exact: true }).click();
      await unlockStory(page, title, NEW_PASSWORD);
      await expect(page.locator('#draft')).toHaveValue('');
      await expect(page.locator('.turn .prose').first()).toContainText('password management');

      // Deleting needs a closed story and a confirmation; Escape cancels safely.
      await openLibrary(page);
      const deleteCopy = await storyAction(storyCard(page, copy), 'Delete…');
      await deleteCopy.click();
      const confirm = page.getByRole('dialog', { name: `Delete “${copy}”?`, exact: true });
      await expect(confirm.getByRole('button', { name: 'Delete story', exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(confirm).toHaveCount(0);
      await expect(deleteCopy).toBeFocused();
      await deleteCopy.click();
      await confirm.getByRole('button', { name: 'Delete story', exact: true }).click();
      await expect(storyCard(page, copy)).toHaveCount(0);
      await expect(storyCard(page, title)).toHaveCount(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

test('branching a password-protected story keeps both copies protected, including the gallery, without generating again', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { title } = await setup(page, 'protected branch');
  await page.getByRole('button', { name: 'Begin the story' }).click();
  await finishReply(page);
  await openGallery(page);
  const gallery = page.locator('section[aria-labelledby="g-bg"]');
  await gallery.locator('input[type="file"][multiple]').setInputFiles({ name: 'Harbour.png', mimeType: 'image/png', buffer: png(52) });
  await expect.poll(() => decodedImages(gallery.locator('.bg-tile'))).toBe(1);
  await page.keyboard.press('Escape');
  await expectSaved(page);
  const before = (await requests(page)).length;
  const fork = async () => {
    await page.getByRole('article', { name: 'Turn 1', exact: true }).press('Enter');
    await page.getByRole('button', { name: 'Branch story from here' }).click();
  };
  const dialog = page.getByRole('dialog', { name: 'Protect the branch' });
  await fork();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('.reader-title')).toHaveText(title);
  await fork();
  await dialog.getByLabel('Password', { exact: true }).fill(NEW_PASSWORD);
  await dialog.getByLabel('Confirm password', { exact: true }).fill(NEW_PASSWORD);
  await dialog.getByRole('button', { name: 'Create protected branch' }).click();
  const copy = `${title} (Branch · turn 1)`;
  await expect(page.locator('.reader-title')).toHaveText(copy, { timeout: 20_000 });
  await lockStory(page, copy);
  await expect(storyCard(page, title).getByRole('button', { name: 'Unlock' })).toBeVisible();
  await expect(page.getByTestId('local-story-list').getByText(copy, { exact: true })).toHaveCount(0);
  await unlockStory(page, copy, NEW_PASSWORD);
  await openGallery(page);
  await expect.poll(() => decodedImages(gallery.locator('.bg-tile'))).toBe(1);
  await page.keyboard.press('Escape');
  await lockStory(page, copy);
  await unlockStory(page, title);
  await expect(page.locator('.turn .prose')).toHaveCount(1);
  expect(await requests(page)).toHaveLength(before);
});

test('clear this browser: settings and local copies go, synced stories return locked', async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext(options('desktop', { width: 1440, height: 900 }));
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const { title } = await setup(page, 'clear browser', { opening: 'A synthetic opening that must survive on the server.' });
    await expectSaved(page);
    await expect.poll(async () => { await syncNow(page); return (await scanServer(page, [title])).found.needle0?.length ?? 0; }, { timeout: 30_000 }).toBeGreaterThan(0);
    await lockStory(page, title);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'Sync & Devices', exact: true }).click();
    await expect(page.getByText('Stories already uploaded to the server are not deleted there', { exact: false })).toBeVisible();
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Clear this browser…', exact: true }).click();
    await expect(page.getByText('This browser was cleared.', { exact: false })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('sillynexus.settings.v1') ?? '')).not.toContain(PROVIDER.replace('http://', ''));
    await page.getByRole('button', { name: '‹ Back to Library', exact: true }).click();
    await expect.poll(async () => { await syncNow(page); return storyCard(page, title).count(); }, { timeout: 30_000 }).toBe(1);
    await unlockStory(page, title);
    await expect(page.locator('.turn .prose').first()).toContainText('must survive on the server');
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('insecure origin: honest notice and protected actions disabled', async ({ browser }) => {
  const context = await browser.newContext(options('desktop', { width: 1440, height: 900 }));
  await context.addInitScript(() => Object.defineProperty(window, 'isSecureContext', { configurable: true, get: () => false }));
  const page = await context.newPage();
  try {
    await signIn(page);
    await expect(page.getByTestId('insecure-notice')).toContainText('HTTPS');
    const form = await openNewStory(page);
    await expect(form.getByLabel('Story password', { exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Import a story…', exact: true })).toBeDisabled();
    for (const unlock of await page.getByTestId('story-list').getByRole('button', { name: 'Unlock', exact: true }).all()) await expect(unlock).toBeDisabled();
  } finally {
    await context.close();
  }
});
