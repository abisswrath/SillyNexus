import { test, expect } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import {
  APP, closeSettings, connect, decodedImages, expectSaved, finishReply, lockStory, openGallery, openLibrary, openNewStory, openSettings, PASSWORD, png, reloadAndUnlock, requests, scanServer, setup, signIn,
  storyAction, storyCard, syncNow, uniqueMarker, unlockStory,
} from './support.ts';

const say = async (page: Page, text: string) => {
  await page.locator('#draft').fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await finishReply(page);
};
/** The upload goes on after the story is saved, so another device may need more than one sync to hear about it. */
const hears = (page: Page, check: () => Promise<void>) => expect(async () => { await syncNow(page); await check(); }).toPass({ timeout: 20_000 });
const reads = (page: Page, turns: string[]) => hears(page, () => expect(page.locator('.turn')).toContainText(turns, { timeout: 1000 }));

/** The same story without a password, with one turn played, open on a computer and on a phone. */
async function pair(browser: Browser) {
  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', baseURL: APP });
  const hand = await browser.newContext({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce', baseURL: APP });
  const pc = await desk.newPage(), phone = await hand.newPage();
  const errors: string[] = [];
  for (const page of [pc, phone]) { page.setDefaultTimeout(20_000); page.on('pageerror', (e) => errors.push(e.message)); }
  const title = `Two devices ${uniqueMarker('Pair')}`;
  await signIn(pc);
  await connect(pc);
  const form = await openNewStory(pc);
  await form.getByLabel('Title', { exact: true }).fill(title);
  await form.getByLabel(/^Premise/).fill('A synthetic crossing.');
  await form.getByLabel(/^Opening text/).fill('The road splits.');
  await form.getByRole('button', { name: 'Create story', exact: true }).click();
  await expect(pc.locator('.reader-title')).toHaveText(title);
  await say(pc, 'SHAREDROAD We set out.');
  await expectSaved(pc);
  await signIn(phone);
  await connect(phone);
  await openLibrary(phone);
  await hears(phone, () => expect(storyCard(phone, title)).toBeVisible({ timeout: 1000 }));
  await storyCard(phone, title).getByRole('button', { name: 'Open', exact: true }).click();
  await reads(phone, ['The road splits.', 'SHAREDROAD']);
  return { desk, pc, phone, title, errors, close: async () => { await desk.close(); await hand.close(); } };
}

test('two devices or tabs play on from the same save, and both versions are kept', async ({ browser }, info) => {
  test.setTimeout(180_000);
  const { desk, pc, phone, title, errors, close } = await pair(browser);
  try {
    // The phone does not hear about the computer until both have played.
    await phone.route('**/api/plain-stories', (route) => route.abort());
    await say(pc, 'PCROAD I go left.');
    await expectSaved(pc);
    await say(phone, 'PHONEROAD I go right.');
    const banner = phone.locator('.newer-banner');
    await expect(banner).toContainText('Turns played only here are kept as another playthrough.');
    await phone.screenshot({ path: info.outputPath('two-devices-notice.png') });

    await phone.unroute('**/api/plain-stories');
    await banner.getByRole('button', { name: 'Reload', exact: true }).click();
    await expect(phone.locator('.toast')).toContainText('“Playthrough 1 (unsynced turns)”');
    await expect(banner).toHaveCount(0);
    await expect(phone.locator('.turn')).toContainText(['The road splits.', 'SHAREDROAD', 'PCROAD']);
    await expect(phone.locator('.narrative')).not.toContainText('PHONEROAD');
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await phone.screenshot({ path: info.outputPath('two-devices-kept.png') });

    // The computer receives the phone's turns too, and can go on with them.
    const header = pc.getByRole('button', { name: /^Playthroughs: / });
    await hears(pc, () => expect(header).toBeVisible({ timeout: 1000 }));
    await header.click();
    const dialog = pc.getByRole('dialog', { name: 'Playthroughs', exact: true });
    await expect(dialog.getByTestId('playthrough')).toHaveCount(2);
    await pc.screenshot({ path: info.outputPath('two-devices-list.png') });
    await dialog.getByRole('button', { name: 'Play “Playthrough 1 (unsynced turns)”', exact: true }).click();
    await expect(pc.locator('.turn')).toContainText(['The road splits.', 'SHAREDROAD', 'PHONEROAD']);
    await expect(pc.locator('.narrative')).not.toContainText('PCROAD');
    await say(pc, 'JOINEDROAD I follow the phone.');
    await reads(phone, ['PHONEROAD', 'JOINEDROAD']);

    // A second tab of the same browser follows the first one, with a draft still in the message box.
    const tab = await desk.newPage();
    tab.setDefaultTimeout(20_000);
    tab.on('pageerror', (e) => errors.push(e.message));
    await tab.goto(APP);
    await storyCard(tab, title).getByRole('button', { name: 'Open', exact: true }).click();
    await expect(tab.locator('.turn')).toContainText(['JOINEDROAD']);
    await tab.locator('#draft').fill('TABROAD I take the bridge.');
    await say(pc, 'FIRSTTAB I wait here.');
    await reads(tab, ['JOINEDROAD', 'FIRSTTAB']);
    await expect(tab.locator('#draft')).toHaveValue('TABROAD I take the bridge.');
    await tab.getByRole('button', { name: 'Send message', exact: true }).click();
    await finishReply(tab);
    await expectSaved(tab);
    // Without a look at the other tab, the first one plays on from an older version: both are kept.
    await say(pc, 'BLINDROAD I go back.');
    const notice = pc.locator('.newer-banner');
    await expect(notice).toContainText('saved in another tab or device');
    await notice.getByRole('button', { name: 'Reload', exact: true }).click();
    await expect(pc.locator('.turn')).toContainText(['FIRSTTAB', 'TABROAD']);
    await expect(pc.locator('.narrative')).not.toContainText('BLINDROAD');
    await header.click();
    await expect(dialog.getByTestId('playthrough')).toHaveCount(3);
    await dialog.getByRole('button', { name: 'Play “Playthrough 1 (unsynced turns 2)”', exact: true }).click();
    await expect(pc.locator('.turn')).toContainText(['FIRSTTAB', 'BLINDROAD']);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test('a phone that cannot save, or is behind when it adds a password, costs no turns', async ({ browser }, info) => {
  test.setTimeout(150_000);
  const { pc, phone, title, errors, close } = await pair(browser);
  try {
    // Its storage is full: the browser takes back every write. The player can still get out.
    await phone.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
        const request = put.apply(this, args);
        if (!('spaceFreed' in window) && this.transaction.db.name === 'sillynexus-local-stories') this.transaction.abort();
        return request;
      };
    });
    await say(phone, 'FULLROAD I cannot be saved.');
    await expect(phone.locator('.newer-banner')).toContainText('Could not save');
    await say(pc, 'PCROAD I go on.');
    await expectSaved(pc);
    const reload = phone.locator('.newer-banner').getByRole('button', { name: 'Reload', exact: true });
    await hears(phone, () => expect(reload).toBeVisible({ timeout: 1000 }));
    await reload.click();
    await expect(phone.getByTestId('stale-banner')).toBeVisible();
    await phone.screenshot({ path: info.outputPath('phone-full.png') });
    await phone.getByRole('button', { name: 'Discard my changes and reopen', exact: true }).click();
    await expect(phone.locator('.turn')).toContainText(['SHAREDROAD']);
    await expect(phone.locator('.narrative')).not.toContainText('FULLROAD');
    await phone.evaluate(() => { Object.assign(window, { spaceFreed: true }); });
    await reads(phone, ['SHAREDROAD', 'PCROAD']);

    // The password is added on the phone before it hears about the last turn of the computer.
    await openLibrary(phone);
    await phone.route('**/api/plain-stories', (route) => route.abort());
    await say(pc, 'LATEROAD One more.');
    await expectSaved(pc);
    await expect.poll(async () => JSON.stringify(await (await pc.request.get('/api/plain-stories')).json())).toContain('"turns":4');
    await phone.unroute('**/api/plain-stories');
    await (await storyAction(storyCard(phone, title), 'Encrypt with password…')).click();
    const encrypt = phone.getByRole('dialog', { name: `Encrypt “${title}”`, exact: true });
    await encrypt.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await encrypt.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
    await encrypt.getByRole('button', { name: 'Encrypt story', exact: true }).click();
    await expect(encrypt).toHaveCount(0);
    await unlockStory(phone, title);
    await expect(phone.locator('.turn')).toContainText(['SHAREDROAD', 'PCROAD', 'LATEROAD']);
    // The computer finds the protected story in place of the one it had open.
    await hears(pc, () => expect(storyCard(pc, title).getByRole('button', { name: 'Unlock', exact: true })).toBeVisible({ timeout: 1000 }));
    await expect(storyCard(pc, title)).toHaveCount(1);
    await unlockStory(pc, title);
    await expect(pc.locator('.turn')).toContainText(['PCROAD', 'LATEROAD']);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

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
    const play = async (text: string) => {
      await say(page, text);
      await expect(page.locator('.turn')).toContainText([text]);
    };
    try {
      const { title } = await setup(page, `runs ${name}`, { opening: 'The lamp is lit.' });
      await openGallery(page);
      const gallery = page.locator('section[aria-labelledby="g-bg"]');
      await gallery.locator('input[type="file"][multiple]').setInputFiles({ name: 'Harbour.png', mimeType: 'image/png', buffer: png(61) });
      await expect.poll(() => decodedImages(gallery.locator('.bg-tile'))).toBe(1);
      await page.keyboard.press('Escape');
      await play('FIRSTROAD I walk north.');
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
      await play('SECONDROAD I walk south.');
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
      const local = storyCard(page, title).filter({ hasText: 'No password' });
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
