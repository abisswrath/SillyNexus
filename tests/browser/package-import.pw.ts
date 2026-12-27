import { test, expect } from '@playwright/test';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PASSWORD, APP, bodyHits, captureAppBodies, closeSettings, decodedImages, lockStory, openGallery, openLibrary, openSettings, portraitPng, scanBrowser, scanServer, setup, signIn, storyAction, storyCard, syncNow, uniqueMarker, unlockStory } from './support.ts';

const pkg = readFileSync(join('public', 'story-authoring', 'example-package.zip'));
const example = readFileSync(join('public', 'story-authoring', 'example.story.json'), 'utf8');
const ACCEPT = '[data-testid="import-drop"] input[type="file"][accept*=".zip"]';
const TITLE = 'The Lantern Keeper of Marrow Quay';
const EXTRA_PW = 'synthetic extra prompt password 2026';
const VIEWPORTS = [
  ['desktop', { width: 1440, height: 900 }],
  ['mobile', { width: 390, height: 844 }],
] as const;

test('update from ZIP keeps a protected playthrough and its password after reopening', async ({ page }) => {
  const opening = 'The keeper lowers the lamp.';
  const { title } = await setup(page, 'update ZIP', { opening });
  const revised = `${title} revised`;
  await openSettings(page);
  const file = {
    name: 'update.zip', mimeType: 'application/zip', buffer: zip([
      ['story.json', Buffer.from(JSON.stringify({ format: 'sillynexus.story', version: 3,
        story: { title: revised, premise: 'New premise', cover: 'book.png', opening: 'Another opening.' } }))],
      ['book.png', portraitPng(38, { width: 300, height: 450 })],
    ]),
  };
  const dialog = page.getByRole('dialog', { name: 'Update from package' });
  for (const apply of [false, true]) {
    await page.getByRole('button', { name: /^Update from package/ }).click();
    await dialog.locator('input[type=file]').setInputFiles(file);
    await expect(dialog).toContainText(revised);
    await dialog.getByRole('button', { name: apply ? 'Apply update' : 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.reader-title')).toHaveText(apply ? revised : title);
  }
  await closeSettings(page);
  await lockStory(page, revised);
  await unlockStory(page, revised);
  await expect(page.locator('.turn .prose')).toContainText(opening);
  await openSettings(page);
  await expect(page.locator('.settings-cover')).toContainText('New premise');
  await expect.poll(() => decodedImages(page.locator('.settings-cover'))).toBe(1);
});

// Minimal stored-entry ZIP writer (UTF-8 names) so synthetic packages are built in the test.
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zip(files: Array<[string, Buffer]>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of files) {
    const n = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(0x21, 12);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    parts.push(h, n, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(0x21, 14);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

/** A synthetic package based on the example story: cover, two character covers and `bg`/`fg` gallery images. */
function syntheticPackage(title: string, bg: number, fg: number, opts: { missing?: boolean } = {}): Buffer {
  const doc = JSON.parse(example);
  const s = doc.story;
  s.title = title;
  s.backgrounds = Array.from({ length: bg }, (_, i) => ({ label: `synthetic backdrop ${i + 1}`, image: `images/backgrounds/bg-${i + 1}.png` }));
  s.foregrounds = Array.from({ length: fg }, (_, i) => ({ label: `synthetic figure ${i + 1}`, image: `images/foregrounds/fg-${i + 1}.png` }));
  s.scene.background = 'synthetic backdrop 1';
  s.scene.foreground = 'synthetic figure 1';
  const files: Array<[string, Buffer]> = [['story.json', Buffer.from(JSON.stringify(doc, null, 2))]];
  files.push(['images/cover.png', portraitPng(1)]);
  for (const c of s.cast) files.push([c.cover, portraitPng(c.isPlayer ? 2 : 3)]);
  s.backgrounds.forEach((b: { image: string }, i: number) => files.push([b.image, portraitPng(10 + i)]));
  s.foregrounds.forEach((f: { image: string }, i: number) => files.push([f.image, portraitPng(60 + i, { cutout: true })]));
  if (opts.missing) files.splice(files.findIndex(([n]) => n === s.foregrounds[0].image), 1);
  return zip(files);
}

async function newPage(browser: import('@playwright/test').Browser, name: string, viewport: { width: number; height: number }) {
  const context = await browser.newContext({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', baseURL: APP });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { context, page, errors };
}

const packageDialog = (page: Page) => page.getByRole('dialog', { name: 'Import story package', exact: true });

test('locked jackets: visible after import and reload, a new browser must open once, and hiding forgets only its previews', async ({ browser }, info) => {
  test.setTimeout(150_000);
  const { context: desktop, page: p } = await newPage(browser, 'desktop', { width: 1440, height: 900 });
  const { context: phone, page: q } = await newPage(browser, 'mobile', { width: 390, height: 844 });
  const title = 'The Observatory at Dusk', marker = uniqueMarker('PRIVATEPREMISE');
  const art = portraitPng(5, { width: 640, height: 960 }), backdrop = portraitPng(7, { width: 320, height: 480 });
  const jacket = (page: Page) => storyCard(page, title).getByTestId('library-cover-preview');
  const thumbBytes = async (page: Page) => {
    // The browser only loads a cover once it is on screen.
    await jacket(page).scrollIntoViewIfNeeded();
    const bytes = await jacket(page).evaluate(async el => {
      if (!(el instanceof HTMLImageElement)) throw Error('Expected the cover image');
      await el.decode();
      const b = new Uint8Array(await (await fetch(el.src)).arrayBuffer());
      return { w: el.naturalWidth, h: el.naturalHeight, data: Array.from(b) };
    });
    expect(bytes.w).toBeGreaterThan(0); expect(bytes.w).toBeLessThanOrEqual(240);
    expect(bytes.h).toBeLessThanOrEqual(360); expect(bytes.w / bytes.h).toBeCloseTo(2 / 3, 2);
    expect(bytes.data.length).toBeLessThanOrEqual(65536);
    return Buffer.from(bytes.data);
  };
  const upload = async (label: string, cover: Buffer | null) => {
    const manifest = { format: 'sillynexus.story', version: 2, story: {
      title: label, premise: marker, ...(cover ? { cover: 'art/cover.png' } : {}),
      backgrounds: [{ label: 'Overlook', image: 'art/back.png' }], play: { media: { enabled: false } },
    } };
    const entries: Array<[string, Buffer]> = [['story.json', Buffer.from(JSON.stringify(manifest))], ['art/back.png', backdrop]];
    if (cover) entries.push(['art/cover.png', cover]);
    await p.locator(ACCEPT).setInputFiles({ name: 'synthetic-shelf.zip', mimeType: 'application/zip', buffer: zip(entries) });
    const dialog = packageDialog(p);
    await dialog.getByLabel('Story password', { exact: true }).check();
    await dialog.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await dialog.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
    await dialog.getByRole('button', { name: 'Import and protect', exact: true }).click();
    await dialog.getByTestId('import-done').click();
  };
  try {
    const wire = captureAppBodies(p);
    await signIn(p); await openLibrary(p);
    await upload('The Winter Almanac', null);
    await upload('Atlas of Slow Rivers', portraitPng(2, { width: 400, height: 600 }));
    await upload(title, art);
    const card = storyCard(p, title);
    await expect(card.getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
    await expect(jacket(p)).toBeVisible();
    const preview = await thumbBytes(p);
    expect(preview.equals(art)).toBe(false); expect(preview.equals(backdrop)).toBe(false);
    await expect(storyCard(p, 'Atlas of Slow Rivers').getByTestId('library-cover-preview')).toBeVisible();
    await expect(storyCard(p, 'The Winter Almanac').locator('img')).toHaveCount(0);
    await p.reload(); await expect(jacket(p)).toBeVisible();
    expect((await thumbBytes(p)).equals(preview)).toBe(true);
    await expect(p.locator('.reader')).toHaveCount(0); await expect(p.locator('body')).not.toContainText(marker);
    const coverButton = card.getByRole('button', { name: 'Unlock', exact: true });
    const frame = await card.locator('.library-jacket').boundingBox();
    expect(frame).not.toBeNull(); expect(frame!.width / frame!.height).toBeCloseTo(2 / 3, 2);
    await coverButton.focus(); await p.keyboard.press('Enter');
    const lockedDialog = p.getByRole('dialog', { name: `Unlock “${title}”`, exact: true });
    await expect(lockedDialog.getByLabel('Password', { exact: true })).toBeVisible();
    await p.keyboard.press('Escape');
    await expect(lockedDialog).toHaveCount(0); await expect(coverButton).toBeFocused();
    await jacket(p).click(); await expect(lockedDialog).toBeVisible();
    await lockedDialog.getByRole('button', { name: 'Cancel' }).click();
    await p.screenshot({ path: info.outputPath('desktop-library.png'), animations: 'disabled' });
    const stored = await scanBrowser(p, [marker, PASSWORD], [art, backdrop, preview]);
    expect(stored.records['idb:sillynexus-library-covers/rows']).toBe(2);
    expect(stored.hits).toEqual([]);
    expect((await scanServer(p, [marker, PASSWORD], [art, backdrop, preview])).found).toEqual({});
    expect(bodyHits(wire, [marker, PASSWORD], [art, backdrop, preview])).toEqual([]);

    await signIn(q); await openLibrary(q);
    await expect(storyCard(q, title).getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
    await expect(jacket(q)).toHaveCount(0);
    const wrong = await unlockStory(q, title, 'incorrect synthetic password', 'password', false);
    await expect(wrong.getByRole('alert')).toBeVisible(); await wrong.getByRole('button', { name: 'Cancel' }).click();
    await expect(jacket(q)).toHaveCount(0);
    await unlockStory(q, title); await lockStory(q, title); await expect(jacket(q)).toBeVisible();
    await q.screenshot({ path: info.outputPath('phone-library.png'), animations: 'disabled' });
    expect(await q.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const toggle = q.getByLabel('Show cover previews on this browser', { exact: true });
    await toggle.uncheck(); await expect(jacket(q)).toHaveCount(0);
    await expect.poll(async () => (await scanBrowser(q, [])).records['idb:sillynexus-library-covers/rows']).toBe(0);
    await q.reload(); await expect(toggle).not.toBeChecked();
    await toggle.check(); await expect(toggle).toBeEnabled(); await expect(toggle).toBeChecked();
    await expect(jacket(q)).toHaveCount(0); // Nothing to regenerate while locked.
    await expect(jacket(p)).toBeVisible();
    await upload('Night Letters', null); await upload('The longest crossing '.repeat(7).trim(), null);
    const search = p.getByRole('searchbox', { name: 'Search stories' });
    await search.fill('no such edition'); await expect(p.getByText('No story title matches', { exact: false })).toBeVisible();
    // Other suites create "Rain at the observatory …" stories on the shared test server, so search for this title only.
    await search.fill('observatory at dusk'); await expect(p.getByTestId('story-list').getByRole('listitem')).toHaveCount(1);
    await search.fill(''); await expect(card).toBeVisible();

    await unlockStory(p, title); await openGallery(p);
    const coverSection = p.locator('section[aria-labelledby="g-cover"]');
    const coverImage = coverSection.locator('.cover-img');
    const oldSrc = await coverImage.getAttribute('src');
    await coverSection.locator('input[type=file]').setInputFiles({ name: 'replacement.png', mimeType: 'image/png', buffer: portraitPng(9, { width: 320, height: 480 }) });
    await expect(coverImage).toBeVisible();
    await expect.poll(() => coverImage.getAttribute('src')).not.toBe(oldSrc);
    await expect.poll(() => decodedImages(coverSection)).toBe(1);
    await p.getByRole('button', { name: /^Close/ }).first().click(); await lockStory(p, title);
    await expect.poll(async () => (await thumbBytes(p)).equals(preview)).toBe(false);
    await unlockStory(p, title); await openGallery(p); await coverSection.getByRole('button', { name: 'Remove cover', exact: true }).click();
    await p.getByRole('button', { name: /^Close/ }).first().click(); await lockStory(p, title); await p.reload();
    await expect(card).toBeVisible(); await expect(jacket(p)).toHaveCount(0);
    await expect(storyCard(p, 'Atlas of Slow Rivers').getByTestId('library-cover-preview')).toBeVisible();
    await desktop.clearCookies(); await p.reload();
    await expect(p.getByLabel('Passphrase')).toBeVisible();
    await expect(p.getByTestId('library-cover-preview')).toHaveCount(0);
  } finally { await desktop.close(); await phone.close(); }
});

test('native art proportions: 87 synthetic images pass; a landscape backdrop still warns', async ({ page }) => {
  const cover = portraitPng(1, { width: 667, height: 1000 });
  const widePortrait = portraitPng(2, { width: 755, height: 1000 });
  const squareSprite = portraitPng(3, { width: 1000, height: 1000, cutout: true });
  const tallSprite = portraitPng(4, { width: 666, height: 1000, cutout: true });
  const cast = [0, 1, 2].map(i => ({ name: `Actor ${i}`, isPlayer: i === 0, cover: `cast/${i}.png` }));
  const gallery = (role: string, count: number) => Array.from({ length: count }, (_, i) =>
    ({ label: `${role} ${i}`, image: `${role}/${i}.png` }));
  const backgrounds = gallery('backdrop', 43), foregrounds = gallery('figure', 40);
  const doc = { format: 'sillynexus.story', version: 2, story: {
    title: 'The glassworks', premise: 'Three artists meet at the glassworks.', cover: 'cover.png', cast, backgrounds, foregrounds,
  } };
  const files: Array<[string, Buffer]> = [['story.json', Buffer.from(JSON.stringify(doc))], ['cover.png', cover]];
  cast.forEach((c, i) => files.push([c.cover, portraitPng(5 + i, i ? { width: 667, height: 889 } : { width: 750, height: 1000 })]));
  backgrounds.forEach((b, i) => files.push([b.image, i === 42 ? widePortrait : cover]));
  foregrounds.forEach((f, i) => files.push([f.image, i < 27 ? squareSprite : i < 38 ? tallSprite : cover]));
  await signIn(page);
  const input = page.locator(ACCEPT), dialog = packageDialog(page), summary = dialog.getByTestId('package-summary');
  const check = () => input.setInputFiles({ name: 'synthetic-art.zip', mimeType: 'application/zip', buffer: zip(files) });
  await check();
  await expect(summary).toContainText('87 images of 2048 allowed', { timeout: 30_000 });
  await expect(summary.locator('li')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  files.find(([path]) => path === backgrounds[0]!.image)![1] = portraitPng(9, { width: 1600, height: 900 });
  await check();
  await expect(summary.locator('li')).toHaveText([/backdrop\/0\.png.*1600×900.*2:3/], { timeout: 30_000 });
});

async function importWithPassword(page: Page, dialog: Locator, shot: string, links: number) {
  await dialog.getByLabel('Story password', { exact: true }).check();
  await dialog.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await dialog.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Import and protect', exact: true }).click();
  const done = dialog.getByTestId('import-done');
  await expect(done).toBeVisible({ timeout: 90_000 });
  for (const id of ['open', 'manifest', 'validate', 'images', 'link', 'encrypt', 'save-images', 'verify', 'save-story', 'upload', 'confirm']) {
    await expect(dialog.getByTestId(`step-${id}`), id).toHaveAttribute('data-status', 'done');
  }
  await expect(dialog.getByTestId('import-result')).toContainText(/^Imported and verified: \d+ images? linked; synced to the server/);
  await expect(dialog.getByTestId('import-links-box')).toBeVisible();
  const rows = dialog.getByTestId('import-links').locator('li');
  await expect(rows).toHaveCount(links);
  await expect(dialog.getByTestId('import-links').locator('li[data-status="ok"]')).toHaveCount(links);
  await expect(done).toHaveText('Done');
  await page.screenshot({ path: shot });
  await done.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.import-report')).toContainText('Imported and verified');
}

/** Width of the decoded background image shown on the stage (0 when it does not decode). */
async function backgroundWidth(page: Page): Promise<number> {
  const css = await page.locator('.scene-window .bg-layer.on').evaluate((el) => getComputedStyle(el).backgroundImage);
  const url = /url\("?(blob:[^")]+)"?\)/.exec(css)?.[1];
  if (!url) return 0;
  return page.evaluate((src) => new Promise<number>((done) => {
    const img = new Image();
    img.onload = () => done(img.naturalWidth);
    img.onerror = () => done(0);
    img.src = src;
  }), url);
}

async function expectGallery(page: Page, counts: { cover: number; chars: number; bg: number; fg: number }) {
  await openGallery(page);
  const section = (id: string) => page.locator(`section[aria-labelledby="${id}"]`);
  await expect.poll(() => decodedImages(section('g-cover')), { timeout: 30_000 }).toBe(counts.cover);
  await expect.poll(() => decodedImages(section('g-chars')), { timeout: 30_000 }).toBe(counts.chars);
  await expect.poll(() => decodedImages(section('g-bg')), { timeout: 30_000 }).toBe(counts.bg);
  await expect.poll(() => decodedImages(section('g-fg')), { timeout: 30_000 }).toBe(counts.fg);
  await expect(section('g-bg').locator('li.tile')).toHaveCount(counts.bg);
  await expect(section('g-fg').locator('li.tile')).toHaveCount(counts.fg);
}

for (const [name, viewport] of VIEWPORTS) {
  test(`${name}: story package import is all-or-nothing and the story opens with every image`, async ({ browser }, info) => {
    test.setTimeout(150_000);
    const { context, page, errors } = await newPage(browser, name, viewport);
    try {
      await setup(page, `package ${name}`);
      await openLibrary(page);
      // The account is shared with other specs: clear stale copies so the card is unambiguous.
      let left = await storyCard(page, TITLE).count();
      while (left > 0) {
        await (await storyAction(storyCard(page, TITLE).first(), 'Delete…')).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Delete story', exact: true }).click();
        await expect(storyCard(page, TITLE)).toHaveCount(left - 1, { timeout: 30_000 });
        left -= 1;
      }
      const before = 0;
      const input = page.locator(ACCEPT);
      const dialog = packageDialog(page);

      // A v2 story.json alone references images and must point to the package route.
      await input.setInputFiles({ name: 'example.story.json', mimeType: 'application/json', buffer: Buffer.from(example) });
      await expect(page.locator('.import-report')).toContainText('import the .zip package');

      // Not a ZIP: a plain headline, the reader's detail in the list, nothing created.
      await input.setInputFiles({ name: 'broken.zip', mimeType: 'application/zip', buffer: Buffer.from('not a zip at all, synthetic') });
      const errs = dialog.getByTestId('package-errors');
      await expect(errs).toBeVisible();
      await expect(errs.locator('p.warn')).toHaveText('This file is not a valid story package. Nothing was imported.');
      await expect(errs.locator('li')).toHaveCount(1);
      await expect(errs.locator('li')).toContainText('Not a valid ZIP package');
      await expect(dialog.getByRole('button', { name: 'Import and protect', exact: true })).toHaveCount(0);
      await page.screenshot({ path: info.outputPath(`package-error-notzip-${name}.png`) });
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(dialog).toHaveCount(0);

      // A package with a missing image names the path and creates nothing.
      const broken = `Missing image ${name}`;
      await input.setInputFiles({ name: 'missing.zip', mimeType: 'application/zip', buffer: syntheticPackage(broken, 2, 2, { missing: true }) });
      await expect(errs.locator('p.warn')).toHaveText('This story package is incomplete or has problems. Nothing was imported.', { timeout: 30_000 });
      await expect(errs.locator('li')).toContainText(['images/foregrounds/fg-1.png']);
      await page.screenshot({ path: info.outputPath(`package-error-missing-${name}.png`) });
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(storyCard(page, broken)).toHaveCount(0);
      await expect(storyCard(page, TITLE)).toHaveCount(before);

      // The complete example package: titled summary with per-kind counts, password, then import.
      await input.setInputFiles({ name: 'example-package.zip', mimeType: 'application/zip', buffer: pkg });
      const summary = dialog.getByTestId('package-summary');
      await expect(summary).toBeVisible({ timeout: 60_000 });
      await expect(summary.getByTestId('package-title')).toHaveText(TITLE);
      await expect(summary.getByTestId('package-counts')).toHaveText('1 cover · 2 character covers · 2 backgrounds · 2 foregrounds');
      await expect(summary).toContainText('7 images of 2048 allowed');
      await expect(summary.locator('li')).toHaveCount(0);
      await expect(summary).toContainText(/MB in the package.*1 GB allowed per story/);
      await page.screenshot({ path: info.outputPath(`package-summary-${name}.png`) });
      await importWithPassword(page, dialog, info.outputPath(`import-done-${name}.png`), 7);
      await expect(dialog).toHaveCount(0);
      await expect(storyCard(page, TITLE)).toHaveCount(before + 1);
      await unlockStory(page, TITLE);

      // The authored scene: decoded background and the authored foreground.
      await expect(page.locator('.scene-window .bg-layer.on')).toHaveCount(1, { timeout: 30_000 });
      await expect.poll(() => backgroundWidth(page), { timeout: 30_000 }).toBeGreaterThan(0);
      await expect(page.locator('figure.standin.on img')).toHaveAttribute('alt', 'Captain Odalys');
      await expect.poll(() => decodedImages(page.locator('figure.standin.on')), { timeout: 30_000 }).toBe(1);
      await page.screenshot({ path: info.outputPath(`package-opened-${name}.png`) });

      await expectGallery(page, { cover: 1, chars: 2, bg: 2, fg: 2 });
      for (const [section, ratio] of [['g-cover', 2 / 3], ['g-chars', 3 / 4], ['g-bg', 2 / 3]] as const) {
        const art = page.locator(`section[aria-labelledby="${section}"] img`).first();
        await expect(art).toHaveCSS('object-fit', 'cover');
        const frame = (await art.boundingBox())!;
        expect(frame.width / frame.height).toBeCloseTo(ratio, 2);
      }
      // The authored scene items are the ones on stage.
      const tile = (section: string, kind: string, label: string) =>
        page.locator(`section[aria-labelledby="${section}"] li.tile`).filter({ has: page.getByLabel(`Rename ${kind} ${label}`) });
      await expect(tile('g-fg', 'foreground', 'captain odalys stern').getByText('On stage')).toBeVisible();
      await expect(tile('g-fg', 'foreground', 'captain odalys softened').getByText('On stage')).toHaveCount(0);
      await expect(tile('g-bg', 'background', 'harbor dusk').getByText('On stage')).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test(`${name}: a failed media upload warns with the server reason and keeps the story on this device`, async ({ browser }, info) => {
    test.setTimeout(150_000);
    const { context, page, errors } = await newPage(browser, name, viewport);
    try {
      const title = `Upload warning ${name} ${Date.now().toString(36)}`;
      await setup(page, `package warn ${name}`);
      await openLibrary(page);
      const reason = 'The image is larger than the server limit.';
      await page.route('**/api/library/*/media/*', (route) => (route.request().method() === 'PUT'
        ? route.fulfill({ status: 413, contentType: 'application/json', body: JSON.stringify({ error: { code: 'payload_too_large', message: reason } }) })
        : route.continue()));
      const dialog = packageDialog(page);
      await page.locator(ACCEPT).setInputFiles({ name: 'warn.zip', mimeType: 'application/zip', buffer: syntheticPackage(title, 2, 2) });
      await expect(dialog.getByTestId('package-summary')).toBeVisible({ timeout: 60_000 });
      await dialog.getByLabel('Story password', { exact: true }).check();
      await dialog.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await dialog.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
      await dialog.getByRole('button', { name: 'Import and protect', exact: true }).click();
      const done = dialog.getByTestId('import-done');
      await expect(done).toBeVisible({ timeout: 90_000 });
      await expect(dialog.getByTestId('step-verify')).toHaveAttribute('data-status', 'done');
      await expect(dialog.getByTestId('step-save-story')).toHaveAttribute('data-status', 'done');
      await expect(dialog.getByTestId('step-upload')).toHaveAttribute('data-status', 'warning');
      await expect(dialog.getByTestId('step-upload')).toContainText('⚠');
      await expect(dialog.getByTestId('step-message-upload')).toContainText(reason);
      await expect(dialog.getByTestId('import-result')).toContainText('safe on this device');
      await expect(dialog.getByTestId('import-result')).toContainText(reason);
      await page.screenshot({ path: info.outputPath(`import-upload-warning-${name}.png`) });
      await done.click();
      await expect(dialog).toHaveCount(0);
      await expect(page.locator('.import-report')).toContainText('safe on this device');
      await expect(storyCard(page, title)).toHaveCount(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test(`${name}: a 40-image synthetic package shows progress and imports every image`, async ({ browser }, info) => {
    test.setTimeout(240_000);
    const { context, page, errors } = await newPage(browser, name, viewport);
    try {
      const title = `Forty images ${name} ${Date.now().toString(36)}`;
      const big = syntheticPackage(title, 18, 19);
      await setup(page, `package forty ${name}`);
      await openLibrary(page);
      const dialog = packageDialog(page);
      // Slow the CPU so the per-image progress is observable, then restore it.
      const cdp = await (context as BrowserContext).newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
      await page.locator(ACCEPT).setInputFiles({ name: 'forty.zip', mimeType: 'application/zip', buffer: big });
      // The summary can replace the entire progress panel between two assertions.
      const checkingImages = page.locator('[data-testid="step-images"][data-status="running"]', { hasText: /\d+ of 40/ });
      await expect(dialog.filter({ has: checkingImages }).getByRole('progressbar')).toBeVisible({ timeout: 60_000 });
      await page.screenshot({ path: info.outputPath(`package-progress-${name}.png`) });
      const summary = dialog.getByTestId('package-summary');
      await expect(summary).toBeVisible({ timeout: 120_000 });
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await expect(summary.getByTestId('package-title')).toHaveText(title);
      await expect(summary.getByTestId('package-counts')).toHaveText('1 cover · 2 character covers · 18 backgrounds · 19 foregrounds');
      await expect(summary).toContainText('40 images of 2048 allowed');
      await page.screenshot({ path: info.outputPath(`package-summary-forty-${name}.png`) });
      await importWithPassword(page, dialog, info.outputPath(`import-done-forty-${name}.png`), 40);
      await unlockStory(page, title);
      await expect.poll(() => backgroundWidth(page), { timeout: 30_000 }).toBeGreaterThan(0);
      await expectGallery(page, { cover: 1, chars: 2, bg: 18, fg: 19 });
      await expect(page.getByTestId('storage-meter')).toContainText(/\d+(\.\d)? MB of 1 GB used · 40 images/, { timeout: 30_000 });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

test('desktop: a package import can attach the app global policy', async ({ browser }, info) => {
  test.setTimeout(180_000);
  const { context, page, errors } = await newPage(browser, 'desktop', { width: 1440, height: 900 });
  const marker = uniqueMarker('PKGEXTRA');
  const card = page.getByTestId('app-policy-card');
  let extraSet = false;
  try {
    await setup(page, 'package extra');
    await openLibrary(page);
    if (!(await card.evaluate((e) => (e as HTMLDetailsElement).open))) await card.locator('summary').click();
    await card.getByRole('button', { name: /^Set up/ }).click();
    const setupDialog = page.getByRole('dialog', { name: 'Set up app global policy' });
    await setupDialog.locator('textarea').fill(`Always mention ${marker}.`);
    await setupDialog.getByLabel('Password', { exact: true }).fill(EXTRA_PW);
    await setupDialog.getByLabel('Confirm password', { exact: true }).fill(EXTRA_PW);
    await setupDialog.getByRole('button', { name: 'Encrypt and save', exact: true }).click();
    await expect(setupDialog).toHaveCount(0);
    extraSet = true;
    // A reload locks the policy, so the import has to ask for its password.
    await page.reload();
    await openLibrary(page);

    const title = `Package extra ${Date.now().toString(36)}`;
    await page.locator(ACCEPT).setInputFiles({ name: 'extra.zip', mimeType: 'application/zip', buffer: syntheticPackage(title, 1, 1) });
    const dialog = packageDialog(page);
    await expect(dialog.getByTestId('package-summary')).toBeVisible({ timeout: 60_000 });
    await dialog.getByLabel('Attach my app global policy').check();
    await dialog.getByLabel('Story password', { exact: true }).check();
    await dialog.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await dialog.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);

    // Wrong policy password: an error, nothing created.
    await dialog.getByLabel('Policy password').fill('not the right password');
    await dialog.getByRole('button', { name: 'Import and protect', exact: true }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await page.screenshot({ path: info.outputPath('package-extra-wrong-desktop.png') });
    await expect(storyCard(page, title)).toHaveCount(0);

    await dialog.getByLabel('Policy password').fill(EXTRA_PW);
    await dialog.getByRole('button', { name: 'Import and protect', exact: true }).click();
    await dialog.getByTestId('import-done').click({ timeout: 60_000 });
    await expect(dialog).toHaveCount(0);
    await expect(storyCard(page, title)).toHaveCount(1);
    await unlockStory(page, title);

    await openSettings(page, 'Writing');
    await expect(page.getByTestId('story-policy')).toContainText('Attached');
    await page.locator('summary').filter({ hasText: 'Custom prompts' }).click();
    const narrator = page.getByRole('textbox', { name: /^Storyteller prompt/ });
    await expect(narrator).toBeVisible();
    expect(await narrator.inputValue()).not.toContain(marker);
    expect(errors).toEqual([]);
  } finally {
    if (extraSet) {
      // The policy is account-wide; remove it so later specs start from "Not set".
      await closeSettings(page).catch(() => {});
      await openLibrary(page);
      if (!(await card.evaluate((e) => (e as HTMLDetailsElement).open))) await card.locator('summary').click();
      await card.getByRole('button', { name: /^Remove/ }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
      await expect(card).toContainText('Not set');
      await syncNow(page);
      await page.waitForTimeout(1500);
    }
    await context.close();
  }
});

test('desktop: a ZIP dropped on the import row opens the package dialog and a non-story file is refused', async ({ browser }, info) => {
  test.setTimeout(120_000);
  const { context, page, errors } = await newPage(browser, 'desktop', { width: 1440, height: 900 });
  try {
    await setup(page, 'package drop');
    await openLibrary(page);
    const drop = page.getByTestId('import-drop');
    const dropFile = async (name: string, type: string, bytes: Buffer) => {
      const dt = await page.evaluateHandle(({ n, t, b }) => {
        const d = new DataTransfer();
        d.items.add(new File([new Uint8Array(b)], n, { type: t }));
        return d;
      }, { n: name, t: type, b: [...bytes] });
      await drop.dispatchEvent('dragover', { dataTransfer: dt });
      await drop.dispatchEvent('drop', { dataTransfer: dt });
    };
    await dropFile('notes.txt', 'text/plain', Buffer.from('plain synthetic text'));
    await expect(page.locator('.import-report')).toContainText('Drop a .zip story package, a .json story file or a character card (.png or .json).');
    // Several files dropped together open the list instead of only taking the first one.
    const both = await page.evaluateHandle(() => {
      const d = new DataTransfer();
      for (const n of ['one', 'two']) d.items.add(new File([JSON.stringify({ format: 'sillynexus.story', version: 3, story: { title: n, premise: 'P' } })], `${n}.json`, { type: 'application/json' }));
      return d;
    });
    await drop.dispatchEvent('drop', { dataTransfer: both });
    const several = page.getByRole('dialog', { name: 'Import several stories', exact: true });
    await expect(several.getByRole('button', { name: 'Import 2 stories', exact: true })).toBeEnabled();
    await several.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(several).toHaveCount(0);
    await dropFile('example-package.zip', 'application/zip', pkg);
    const dialog = packageDialog(page);
    await expect(dialog.getByTestId('package-summary')).toBeVisible({ timeout: 60_000 });
    await expect(dialog.getByTestId('package-title')).toHaveText(TITLE);
    await page.screenshot({ path: info.outputPath('package-drop-desktop.png') });
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

for (const [name, viewport] of VIEWPORTS) {
  test(`${name}: many files are checked first, imported one by one and never duplicated by accident`, async ({ browser }, info) => {
    test.setTimeout(150_000);
    const { context, page, errors } = await newPage(browser, name, viewport);
    const tag = `${name} ${Date.now().toString(36)}`;
    const json = (title: string, extra = {}) => ({ name: `${title}.json`, mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ format: 'sillynexus.story', version: 3, story: { title, premise: 'Synthetic.', opening: `${title} begins.`, ...extra } })) });
    const [first, second, third] = ['Tide', 'Ember', 'Frost'].map((x) => `${x} ${tag}`) as [string, string, string];
    const packed = { name: `${third}.zip`, mimeType: 'application/zip', buffer: zip([
      ['story.json', json(third, { cover: 'book.png' }).buffer], ['book.png', portraitPng(41, { width: 300, height: 450 })],
    ]) };
    const photo = { name: 'photo.png', mimeType: 'image/png', buffer: portraitPng(42) };
    try {
      await setup(page, `bulk ${name}`);
      await openLibrary(page);
      const input = page.locator(ACCEPT);
      const dialog = page.getByRole('dialog', { name: 'Import several stories', exact: true });
      const card = (title: string) => page.locator('.library-book').filter({ hasText: title });
      const row = (title: string) => dialog.getByTestId('bulk-row').filter({ hasText: title });
      await input.setInputFiles([json(first), json('Broken', { mystery: true }), packed, photo, json(second)]);
      await expect(dialog.getByTestId('bulk-import')).toHaveAttribute('data-stage', 'form');
      await expect(dialog.getByTestId('bulk-row')).toHaveCount(4);
      await expect(row('Broken')).toContainText('Cannot be imported');
      await expect(row('Broken')).toContainText('unsupported field "mystery"');
      await expect(row(third)).toContainText('1 image');
      await expect(dialog.getByTestId('bulk-skipped')).toContainText('photo.png');
      expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath(`bulk-form-${name}.png`) });
      await row(second).getByRole('checkbox').uncheck();
      if (name === 'mobile') {
        await dialog.getByLabel('Story password', { exact: true }).check();
        await expect(dialog.getByRole('button', { name: 'Import 2 stories', exact: true })).toBeDisabled();
        await dialog.getByLabel('Password', { exact: true }).fill(PASSWORD);
        await dialog.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
      }
      await dialog.getByRole('button', { name: 'Import 2 stories', exact: true }).click();
      await expect(dialog.getByTestId('bulk-result')).toHaveText('Imported 2 stories.', { timeout: 60_000 });
      await expect(row(first)).toHaveAttribute('data-state', 'done');
      await expect(row(third)).toHaveAttribute('data-state', 'done');
      await expect(row(second)).toContainText('Left out');
      await expect(dialog.getByRole('checkbox')).toHaveCount(0);
      await page.screenshot({ path: info.outputPath(`bulk-done-${name}.png`) });
      await dialog.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(page.locator('.import-report')).toContainText('Imported 2 stories.');
      for (const title of [first, third]) await expect(card(title)).toHaveCount(1);
      await expect(card(second)).toHaveCount(0);

      // The same files again: only the one that is missing stays chosen.
      await input.setInputFiles([json(first), packed, json(second)]);
      await expect(row(first)).toContainText('already in your library');
      await expect(row(first).getByRole('checkbox')).not.toBeChecked();
      await dialog.getByRole('button', { name: 'Import 1 story', exact: true }).scrollIntoViewIfNeeded();
      if (name === 'mobile') {
        await dialog.getByLabel('Story password', { exact: true }).check();
        await dialog.getByLabel('Password', { exact: true }).fill(PASSWORD);
        await dialog.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
      }
      await dialog.getByRole('button', { name: 'Import 1 story', exact: true }).click();
      await expect(dialog.getByTestId('bulk-result')).toHaveText('Imported 1 story.', { timeout: 60_000 });
      await dialog.getByRole('button', { name: 'Done', exact: true }).click();
      for (const title of [first, second, third]) await expect(card(title)).toHaveCount(1);
      if (name === 'mobile') {
        await unlockStory(page, third);
        await expect(page.locator('.turn .prose')).toContainText(`${third} begins.`);
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

test('desktop: a long import can stop and go on, and one failure does not end it', async ({ browser }, info) => {
  test.setTimeout(180_000);
  const { context, page } = await newPage(browser, 'desktop', { width: 1440, height: 900 });
  const tag = Date.now().toString(36);
  const cover = portraitPng(43, { width: 300, height: 450 });
  const files = Array.from({ length: 40 }, (_, i) => {
    const title = `Tale ${String(i + 1).padStart(2, '0')} ${tag}`;
    return { name: `${title}.zip`, mimeType: 'application/zip', buffer: zip([
      ['story.json', Buffer.from(JSON.stringify({ format: 'sillynexus.story', version: 3, story: { title, premise: 'Synthetic.', cover: 'book.png' } }))], ['book.png', cover],
    ]) };
  });
  // Declared as a picture, so it passes the check, but it cannot be decoded when it is imported.
  files[4] = { ...files[4]!, buffer: zip([
    ['story.json', Buffer.from(JSON.stringify({ format: 'sillynexus.story', version: 3, story: { title: `Tale 05 ${tag}`, premise: 'Synthetic.', cover: 'book.png' } }))], ['book.png', cover.subarray(0, 60)],
  ]) };
  try {
    await setup(page, 'bulk long');
    await openLibrary(page);
    await page.locator(ACCEPT).setInputFiles(files);
    const dialog = page.getByRole('dialog', { name: 'Import several stories', exact: true });
    const state = (s: string) => dialog.locator(`[data-testid="bulk-row"][data-state="${s}"]`);
    await dialog.getByRole('button', { name: 'Import 40 stories', exact: true }).click();
    await expect(state('failed')).toHaveCount(1, { timeout: 60_000 });
    await expect.poll(() => state('done').count()).toBeGreaterThan(5);
    await page.screenshot({ path: info.outputPath('bulk-working.png') });
    await dialog.getByRole('button', { name: 'Stop after this file', exact: true }).click();
    await expect(dialog.getByTestId('bulk-result')).toContainText('1 file could not be imported completely.');
    await expect(dialog.getByTestId('bulk-row').first()).toHaveAttribute('data-state', 'failed');
    const before = await state('done').count();
    expect(before).toBeLessThan(39);
    await page.screenshot({ path: info.outputPath('bulk-stopped.png') });
    await dialog.getByRole('button', { name: 'Import the rest…', exact: true }).click();
    await dialog.getByRole('button', { name: `Import ${40 - before} stories`, exact: true }).click();
    await expect(dialog.getByTestId('bulk-result')).toHaveText('Imported 39 stories. 1 file could not be imported completely.', { timeout: 120_000 });
    await expect(state('failed')).toContainText('could not be decoded as an image');
    await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page.locator('.library-book').filter({ hasText: tag })).toHaveCount(39);
    const titles = await page.locator('.library-book .library-book-title').filter({ hasText: tag }).allTextContents();
    expect(new Set(titles).size).toBe(39);
  } finally {
    await context.close();
  }
});
