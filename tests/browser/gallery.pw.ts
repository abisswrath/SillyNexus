import { test, expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { resolve } from 'node:path';
import { setup, connect, openSettings, closeSettings, decodedImages, expectSaved, finishReply, finishReveal, lockStory, openGallery, portraitPng, reloadAndUnlock, requests, selectModel, unlockStory, APP, PROVIDER } from './support.ts';

const SHOTS = resolve('test-results', 'sn012-screens');
const BACKGROUNDS = ['Old_Harbor-at.Night', 'Cafe_Terrace', 'Library_Hall', 'Rooftop_Rain', 'Market_Square', 'Lighthouse_Stairs', 'Garden_Gate', 'Station_Platform'];
const FOREGROUNDS = ['Mira_Vale-Smile', 'Mira_Vale-Very_Angry', 'Stranger_Silhouette', 'Lantern_Prop', 'Rain_Effect', 'Crow', 'Old_Door', 'Teacup'];
const label = (file: string | undefined) => (file ?? '').replace(/[_-]/g, ' ').toLowerCase();

test('picker budget: old stories get headroom and an explicit low cap keeps the scene without retry', async ({ page }) => {
  await page.request.post(`${PROVIDER}/__test/reset`);
  const { title } = await setup(page, 'Budget test');
  const settings = async () => { await openSettings(page); await page.getByRole('tab', { name: 'Visuals' }).click(); };
  const limit = page.getByRole('combobox', { name: /^Picker output limit/ });
  try {
    await settings(); await expect(limit).toHaveValue('4096'); await closeSettings(page);
    await page.request.post(`${PROVIDER}/__test/long-picker`);
    await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
    const first = page.getByRole('article', { name: 'Turn 1', exact: true });
    await expect(first.locator('.turn-metrics')).toContainText('Visual picker: Rowan');
    await finishReply(page);
    const wire = await requests(page);
    expect(wire).toHaveLength(2); expect(wire[1]?.max_tokens).toBe(4096);
    const art = page.locator('.scene-window > svg');
    await expect(art).toHaveAttribute('aria-label', /hall.*Rowan/);
    await settings(); await limit.selectOption('512'); await closeSettings(page);
    await reloadAndUnlock(page, title);
    await connect(page);
    await settings(); await expect(limit).toHaveValue('512'); await closeSettings(page);
    await page.request.post(`${PROVIDER}/__test/media-reply`, { data: '{"foreground":"none","background":"simple:woods"}' });
    await page.locator('#draft').fill('Look toward the garden.');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    const second = page.getByRole('article', { name: 'Turn 2', exact: true });
    await expect(second.locator('.turn-metrics')).toContainText('Requested: 512 tokens');
    await expect(second.locator('.prose')).toContainText('observatory door');
    await expect(art).toHaveAttribute('aria-label', /hall.*Rowan/);
    const all = await requests(page); expect(all).toHaveLength(4);
    expect(all[3]?.max_tokens).toBe(512); expect(all[2]?.max_tokens).toBe(wire[0]?.max_tokens);
  } finally { await page.request.post(`${PROVIDER}/__test/reset`); }
});

/** Gallery frames, image fit, full labels and minimum action size. */
async function measure(section: Locator) {
  return section.locator('li.tile').evaluateAll((tiles) => tiles.map((t) => {
    const frame = t.querySelector('.tile-frame')!.getBoundingClientRect();
    const img = t.querySelector('img') as HTMLImageElement | null;
    const area = t.querySelector('textarea.tile-label') as HTMLTextAreaElement | null;
    const actions = Array.from(t.querySelectorAll('.tile-actions button')).map((a) => a.getBoundingClientRect().height);
    return {
      left: Math.round(t.getBoundingClientRect().left),
      ratio: frame.width / frame.height,
      natural: img ? img.naturalWidth / img.naturalHeight : 0,
      fit: img ? getComputedStyle(img).objectFit : '',
      noFill: img ? getComputedStyle(img).backgroundImage === 'none' && getComputedStyle(img).backgroundColor === 'rgba(0, 0, 0, 0)' : true,
      labelCut: area ? area.scrollHeight > area.clientHeight + 1 : false,
      minAction: Math.min(...actions),
    };
  }));
}

async function artRatio(page: Page, name: '--art-scene-ratio' | '--art-portrait-ratio') {
  return page.evaluate((n) => {
    const v = getComputedStyle(document.documentElement).getPropertyValue(n).trim();
    const [a, b] = v.split('/').map(Number);
    return b ? a! / b : Number(v);
  }, name);
}

async function expectFlatGrid(page: Page, section: Locator, count: number | null, columns: number | null, kind: 'background' | 'foreground' | 'portrait') {
  const expected = await artRatio(page, kind === 'portrait' ? '--art-portrait-ratio' : '--art-scene-ratio');
  expect(expected).toBeCloseTo(kind === 'portrait' ? 3 / 4 : 2 / 3, 3);
  const rows = await measure(section);
  if (count !== null) expect(rows).toHaveLength(count);
  for (const r of rows) {
    expect(r.ratio).toBeCloseTo(expected, 2);
    if (r.natural) expect(r.fit).toBe(kind === 'foreground' ? 'contain' : 'cover');
    if (kind === 'foreground' && r.natural) expect(r.noFill, 'no matte behind the sprite').toBe(true);
    expect(r.labelCut, 'label is fully visible').toBe(false);
    expect(r.minAction).toBeGreaterThanOrEqual(43.5);
  }
  if (columns) expect(new Set(rows.map((r) => r.left)).size).toBe(columns);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

for (const [name, viewport, columns] of [
  ['desktop', { width: 1440, height: 900 }, null],
  ['mobile', { width: 390, height: 844 }, 2],
] as const) {
  test(`${name}: flat 2:3 galleries, show now, picker keys, persistence`, async ({ browser }) => {
    test.setTimeout(240_000);
    const context = await browser.newContext({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', baseURL: APP });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      const { title } = await setup(page, `gallery ${name}`);
      await openSettings(page);
      await page.getByRole('tab', { name: 'Visuals', exact: true }).click();
      await page.getByRole('button', { name: /Choose the media picker model/ }).click();
      await selectModel(page, 'synthetic-visual');
      await page.locator('summary').filter({ hasText: 'Media picker prompts' }).click();
      const customInstructions = 'Choose the artwork that best fits this scene.';
      await page.getByRole('textbox', { name: /^Visual selection instructions/ }).fill(customInstructions, { timeout: 10_000 });
      await page.getByRole('textbox', { name: /^Visual selection input/ }).fill('Use this passage.', { timeout: 10_000 });
      await page.getByRole('tab', { name: 'Overview', exact: true }).click();
      await page.locator('summary').filter({ hasText: 'Protagonist & cast' }).click();
      await page.getByRole('button', { name: 'Add character', exact: true }).click();
      const sheet = page.locator('details.sheet').filter({ hasText: 'New character' });
      await sheet.locator(':scope > summary').click();
      await sheet.getByLabel('Name', { exact: true }).fill('Mira Vale');
      await closeSettings(page);

      await openGallery(page);
      const bgSection = page.locator('section[aria-labelledby="g-bg"]');
      const fgSection = page.locator('section[aria-labelledby="g-fg"]');

      // One flat gallery for backgrounds: eight real 2:3 PNGs plus a broken file that is reported, not stored.
      await bgSection.locator('input[type="file"][multiple]').setInputFiles([
        ...BACKGROUNDS.map((f, i) => ({ name: `${f}.PNG`, mimeType: 'image/png', buffer: portraitPng(i + 1, { width: 666 + (i % 2) }) })),
        { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not an image') },
      ]);
      for (const f of BACKGROUNDS) await expect(bgSection.getByLabel(`Rename background ${label(f)}`)).toBeVisible({ timeout: 30_000 });
      await expect(bgSection.getByRole('alert')).toContainText('broken.png');
      await expect(bgSection.getByRole('status')).toContainText('8 added');
      await expect.poll(() => decodedImages(bgSection)).toBe(8);

      // One flat gallery for foregrounds, not split per character; cast-named files link themselves.
      await fgSection.locator('input[type="file"][multiple]').setInputFiles(
        FOREGROUNDS.map((f, i) => ({ name: `${f}.png`, mimeType: 'image/png', buffer: portraitPng(i + 20, { cutout: true, width: i % 2 ? 1000 : 667 }) })),
      );
      for (const f of FOREGROUNDS) await expect(fgSection.getByLabel(`Rename foreground ${label(f)}`)).toBeVisible({ timeout: 30_000 });
      await expect(fgSection.getByLabel('Character for foreground mira vale smile')).toHaveValue('Mira Vale');
      await expect(fgSection.getByLabel('Character for foreground mira vale very angry')).toHaveValue('Mira Vale');
      await expect(fgSection.getByLabel('Character for foreground crow')).toHaveValue('');
      await expect(page.locator('.g-char, .sprites')).toHaveCount(0);
      await expect.poll(() => decodedImages(fgSection)).toBe(8);
      // A real size, not "Measuring…": the meter must be able to read the images under the served CSP.
      await expect(page.getByTestId('storage-meter')).toContainText(/\d+(\.\d)? MB of 1 GB used · 16 images/);

      const coverBox = (await page.locator('.cover-frame').boundingBox())!;
      expect(coverBox.width / coverBox.height).toBeCloseTo(2 / 3, 2);
      await expectFlatGrid(page, bgSection, 8, columns, 'background');
      await expectFlatGrid(page, fgSection, 8, columns, 'foreground');
      await expectFlatGrid(page, page.locator('section[aria-labelledby="g-chars"]'), null, null, 'portrait');
      expect(await fgSection.locator('.tile-img.fg-img').first().evaluate((i) => getComputedStyle(i).objectPosition)).toBe('50% 100%');
      await bgSection.getByRole('heading', { name: 'Backgrounds', exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/${name}-gallery-backgrounds.png`, animations: 'disabled' });
      await fgSection.getByRole('heading', { name: 'Foregrounds', exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/${name}-gallery-foregrounds.png`, animations: 'disabled' });

      // Show now: both layers render in the scene behind the gallery.
      const bgTile = bgSection.locator('li.tile').filter({ has: page.getByLabel(`Rename background ${label(BACKGROUNDS[1])}`) });
      const fgTile = fgSection.locator('li.tile').filter({ has: page.getByLabel(`Rename foreground ${label(FOREGROUNDS[0])}`) });
      await bgTile.getByRole('button', { name: 'Show now', exact: true }).click();
      await expect(bgTile.getByRole('button', { name: 'Stop showing', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(bgTile.getByText('On stage')).toBeVisible();
      await fgTile.getByRole('button', { name: 'Show now', exact: true }).click();
      await expect(fgTile.getByText('On stage')).toBeVisible();
      await expect(bgSection.getByText('On stage')).toHaveCount(1);
      await expect(fgSection.getByText('On stage')).toHaveCount(1);
      await page.getByRole('button', { name: /^Close/ }).first().click();
      await expect(page.locator('.scene-window .bg-layer.on')).toHaveCount(1);
      await expect.poll(() => page.locator('.scene-window .bg-layer.on').evaluate((el) => getComputedStyle(el).backgroundImage)).toContain('blob:');
      await expect(page.locator('.scene-window svg[role=img]')).toHaveAttribute('aria-label', new RegExp('^Scene: ' + label(BACKGROUNDS[1]) + ' at '));
      await expect(page.locator('figure.standin.on img')).toHaveCount(1);
      await expect.poll(() => decodedImages(page.locator('figure.standin.on'))).toBe(1);

      // The picker returns gallery keys; both must resolve and render, replacing the manual choice.
      await page.request.post(`${PROVIDER}/__test/reset`);
      await page.request.post(`${PROVIDER}/__test/media-reply`, { data: '{"foreground":"f2","background":"b3","name":"Stranger"}' });
      await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
      await finishReveal(page);
      await expect(page.locator('.scene-window svg[role=img]')).toHaveAttribute('aria-label', new RegExp('^Scene: ' +       label(BACKGROUNDS[3]) + ' at '), { timeout: 20_000 });
      await expect(page.locator('figure.standin.on img')).toHaveCount(1);
      await expect(page.locator('figure.standin.on img')).toHaveAttribute('alt', label(FOREGROUNDS[2]));
      await expect.poll(() => decodedImages(page.locator('figure.standin.on'))).toBe(1);
      await page.screenshot({ path: `${SHOTS}/${name}-reader-picked.png`, animations: 'disabled' });

      const all = await requests(page);
      const media = all.find((b) => b.model === 'synthetic-visual' || String(b.messages[0]?.content).includes('Choose visual layers'));
      expect(media, 'media picker request').toBeTruthy();
      const text = JSON.stringify(media);
      expect(all).toHaveLength(2); // One narration + one picker, no repair call.
      expect(text).toContain(customInstructions);
      expect(text).toContain('You push the observatory door');
      for (const f of [...BACKGROUNDS.slice(0, 4), ...FOREGROUNDS.slice(0, 3)]) expect(text).toContain(label(f));
      expect(text).not.toMatch(/data:image|base64|iVBOR|R0lGOD|blob:/);

      // The selection survives save, reload and unlock.
      await reloadAndUnlock(page, title);
      await expect(page.locator('.scene-window svg[role=img]')).toHaveAttribute('aria-label', new RegExp('^Scene: ' + label(BACKGROUNDS[3]) + ' at '));
      await expect(page.locator('figure.standin.on img')).toHaveAttribute('alt', label(FOREGROUNDS[2]));
      await expect.poll(() => decodedImages(page.locator('figure.standin.on'))).toBe(1);
      await expect(page.locator('.scene-window .bg-layer.on')).toHaveCount(1);

      // Unmount boundary: start an upload and close the gallery in the same task, before it can be stored.
      await openGallery(page);
      const tiles = bgSection.locator('li.tile');
      await expect(tiles).toHaveCount(8);
      await page.evaluate(async () => {
        const input = document.querySelector('section[aria-labelledby="g-bg"] input[type="file"][multiple]') as HTMLInputElement;
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0, 0x3b])], 'ghost_scene.gif', { type: 'image/gif' }));
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        const close = Array.from(document.querySelectorAll('button')).find((b) => /^Close/.test(b.getAttribute('aria-label') ?? b.textContent ?? '')) as HTMLElement;
        close.click();
        await new Promise((r) => setTimeout(r, 800));
      });
      await expect(page.getByRole('heading', { name: 'Backgrounds', exact: true })).toHaveCount(0);
      await expectSaved(page);
      await openGallery(page);
      await expect(tiles).toHaveCount(8);
      await expect(page.getByLabel('Rename background ghost scene')).toHaveCount(0);

      // Rename follows the scene reference; removing the shown image clears it.
      const rename = page.getByLabel(`Rename background ${label(BACKGROUNDS[3])}`);
      await rename.fill('rooftop in the rain');
      await rename.blur();
      const renamed = page.getByLabel('Rename background rooftop in the rain');
      await expect(renamed).toBeVisible();
      await expect(page.locator('section[aria-labelledby="g-bg"] li.tile').filter({ has: renamed }).getByText('On stage')).toBeVisible();
      await page.getByRole('button', { name: 'Remove background rooftop in the rain', exact: true }).click();
      await expect(bgSection.getByText('On stage')).toHaveCount(0);
      await expect(tiles).toHaveCount(7);
      await page.getByRole('button', { name: /^Close/ }).first().click();
      await expect(page.locator('.bg-layer.on')).toHaveCount(0);

      // Encrypted images survive lock and unlock: same tiles, every image decodes again.
      await lockStory(page, title);
      await unlockStory(page, title);
      await openGallery(page);
      await expect(tiles).toHaveCount(7);
      await expect.poll(() => decodedImages(tiles)).toBe(7);
      await expect.poll(() => decodedImages(fgSection)).toBe(8);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
