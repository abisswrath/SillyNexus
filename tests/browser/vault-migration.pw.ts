import { test, expect } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import {
  PASSWORD, decodedImages, expectSaved, lockStory, openGallery, png, scanBrowser, scanServer, signIn, storyCard, syncNow, uniqueMarker, unlockStory, APP } from './support.ts';

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['mobile', { width: 390, height: 844 }],
] as const) {
  test(`${name}: legacy plaintext library is protected, verified, then readable copies are deleted`, async ({ browser }, testInfo) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', baseURL: APP });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const markerA = uniqueMarker('LEGACYA');
    const markerB = uniqueMarker('LEGACYB');
    const imageMarker = uniqueMarker('LEGACYIMG');
    const image = png(140, imageMarker);
    const imageId = createHash('sha256').update(image).digest('hex');
    const missingId = randomBytes(32).toString('hex');
    const now = Date.now();
    const titleA = `Legacy lighthouse ${name}`;
    const titleB = `Legacy archive ${name}`;
    const library = {
      version: 2,
      activeId: `s-legacy-${name}-a`,
      stories: [
        { id: `s-legacy-${name}-a`, title: titleA, engine: 'api', premise: `Synthetic legacy premise ${markerA}.`, turns: [{ kind: 'opening', narration: `The lamp turns slowly. ${markerA}`, source: 'author', createdAt: now - 2000 }], backgrounds: [{ label: 'legacy lamp', media: imageId }], createdAt: now - 5000, updatedAt: now - 1000 },
        { id: `s-legacy-${name}-b`, title: titleB, engine: 'api', premise: `Second synthetic legacy story ${markerB}.`, turns: [{ kind: 'opening', narration: `Dust settles on the shelves. ${markerB}`, source: 'author', createdAt: now - 2000 }], backgrounds: [{ label: 'lost picture', media: missingId }], createdAt: now - 5000, updatedAt: now - 1000 },
      ],
    };
    try {
      // Seed the pre-vault storage exactly as older versions wrote it: localStorage library + IndexedDB media.
      await page.goto('/');
      await page.evaluate(async ({ library, id, bytes }) => {
        localStorage.setItem('sillynexus.v1', JSON.stringify(library));
        const data = Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0));
        await new Promise<void>((resolve, reject) => {
          const req = indexedDB.open('sillynexus-media', 1);
          req.onupgradeneeded = () => req.result.createObjectStore('media', { keyPath: 'id' });
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const tx = req.result.transaction('media', 'readwrite');
            tx.objectStore('media').put({ id, blob: new Blob([data], { type: 'image/png' }), type: 'image/png', size: data.length });
            tx.oncomplete = () => { req.result.close(); resolve(); };
            tx.onerror = () => reject(tx.error);
          };
        });
      }, { library, id: imageId, bytes: image.toString('base64') });
      expect((await scanBrowser(page, [markerA], [image])).hits.length).toBeGreaterThan(0);
      await signIn(page);

      const legacy = page.getByTestId('legacy-list');
      const rowA = legacy.locator('li').filter({ has: page.getByText(titleA, { exact: true }) });
      const rowB = legacy.locator('li').filter({ has: page.getByText(titleB, { exact: true }) });
      await expect(rowA).toContainText('1 turn · 1 image · from this browser');
      await expect(rowB).toContainText('1 missing image');
      await expect(rowB.locator('.warn-text')).toContainText('missing and cannot be protected');
      await expect(legacy.getByRole('button', { name: 'Unlock', exact: true })).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText(markerA);
      await page.screenshot({ path: testInfo.outputPath(`${name}-legacy-list.png`), animations: 'disabled', fullPage: true });

      await legacy.getByRole('button', { name: 'Protect all…', exact: true }).click();
      const wizard = page.getByRole('dialog', { name: 'Protect existing stories', exact: true });
      await expect(wizard.getByRole('checkbox', { name: titleA })).toBeChecked();
      await expect(wizard.getByRole('checkbox', { name: titleB })).toBeChecked();
      await wizard.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await wizard.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
      await wizard.getByRole('button', { name: 'Protect 2 stories', exact: true }).click();

      const report = page.getByRole('dialog', { name: 'Migration report', exact: true });
      const list = report.getByTestId('migration-report');
      const reportA = list.locator(':scope > li').filter({ has: page.getByText(titleA, { exact: true }) });
      await expect(reportA).toContainText('Protected and verified', { timeout: 30_000 });
      await expect(list.locator(':scope > li')).toHaveCount(2);
      await expect(report.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
      await page.screenshot({ path: testInfo.outputPath(`${name}-migration-report.png`), animations: 'disabled' });

      // Removing readable copies is a separate destructive confirmation, per verified story.
      for (const row of await list.locator(':scope > li').all()) {
        const remove = row.getByRole('button', { name: 'Delete readable copies…', exact: true });
        if (!(await remove.count())) continue;
        await remove.click();
        const confirm = page.getByRole('dialog', { name: 'Delete readable copies?', exact: true });
        await expect(confirm).toContainText('not affected');
        await confirm.getByRole('button', { name: 'Delete readable copies', exact: true }).click();
        await expect(report).toBeVisible();
      }
      await expect(reportA).toContainText('No readable copies known.');
      const verifiedB = (await list.locator(':scope > li').filter({ has: page.getByText(titleB, { exact: true }) }).textContent())!.includes('Protected and verified');
      await report.getByRole('button', { name: 'Close', exact: true }).click();

      if (verifiedB) await expect(legacy).toHaveCount(0);
      await expect(storyCard(page, titleA)).toHaveCount(1);
      const gone = await scanBrowser(page, verifiedB ? [markerA, markerB, imageMarker] : [markerA, imageMarker], [image]);
      expect(gone.hits).toEqual([]);

      await unlockStory(page, titleA);
      await expect(page.locator('.turn .prose').first()).toContainText(markerA);
      await openGallery(page);
      await expect(page.getByLabel('Rename background legacy lamp')).toBeVisible();
      await expect.poll(() => decodedImages(page.locator('section[aria-labelledby="g-bg"] .bg-tile'))).toBe(1);
      await page.getByRole('button', { name: /^Close/ }).first().click();
      await expectSaved(page);
      await expect.poll(async () => { await syncNow(page); return (await scanServer(page, [titleA])).found.needle0?.length ?? 0; }, { timeout: 30_000 }).toBeGreaterThan(0);
      expect((await scanServer(page, [markerA, markerB, imageMarker], [image])).found).toEqual({});
      await lockStory(page, titleA);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

test('readable leftovers: an identical copy may be deleted, a changed copy is only protected separately', async ({ browser }) => {
  test.setTimeout(150_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: APP });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const title = 'Legacy leftover check';
  const now = Date.now();
  const library = { version: 2, activeId: 's-legacy-leftover', stories: [
    { id: 's-legacy-leftover', title, engine: 'api', premise: 'Synthetic leftover premise.', turns: [{ kind: 'opening', narration: 'The original readable opening.', source: 'author', createdAt: now - 2000 }], createdAt: now - 5000, updatedAt: now - 1000 },
  ] };
  const legacyRow = () => page.getByTestId('legacy-list').locator('li').filter({ has: page.getByText(title, { exact: true }) });
  const protect = async (button: string) => {
    await legacyRow().getByRole('button', { name: button, exact: true }).click();
    const wizard = page.getByRole('dialog', { name: 'Protect existing stories', exact: true });
    await wizard.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await wizard.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
    await wizard.getByRole('button', { name: 'Protect 1 story', exact: true }).click();
    const report = page.getByRole('dialog', { name: 'Migration report', exact: true });
    await expect(report.getByTestId('migration-report')).toContainText('Protected and verified', { timeout: 30_000 });
    await report.getByRole('button', { name: 'Close', exact: true }).click();
  };
  try {
    await page.goto('/');
    await page.evaluate((lib) => localStorage.setItem('sillynexus.v1', JSON.stringify(lib)), library);
    await signIn(page);
    await protect('Protect…');
    await expect(legacyRow()).toContainText('matches this readable copy, so it is left over');
    await expect(legacyRow().getByRole('button')).toHaveCount(0);
    await expect(storyCard(page, title).getByRole('button', { name: 'Delete readable copies…', exact: true })).toBeVisible();

    // The readable copy changes afterwards (for example an older app version kept writing to it).
    await page.evaluate(() => {
      const lib = JSON.parse(localStorage.getItem('sillynexus.v1')!) as { stories: { turns: { narration: string }[]; updatedAt: number }[] };
      lib.stories[0]!.turns[0]!.narration = 'The readable opening, changed after protection.';
      lib.stories[0]!.updatedAt = Date.now();
      localStorage.setItem('sillynexus.v1', JSON.stringify(lib));
    });
    await page.reload();
    await expect(legacyRow()).toContainText('newer than, or different from, the protected story');
    await expect(legacyRow()).not.toContainText('left over');
    await protect('Protect as a separate story…');
    await expect(page.getByTestId('story-list').locator('li').filter({ hasText: title })).toHaveCount(2);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
