import { test, expect } from '@playwright/test';
import { decodedImages, finishReply, openGallery, reloadAndUnlock, setup, turnTexts } from './support.ts';

// Safari's engine as an iPhone. Every other test runs in Chromium.
test('iPhone: a protected story is played, illustrated and still there after a reload', async ({ page }) => {
  test.slow();
  const errors: string[] = [];
  // WebKit reports a request that the reload cancelled as an error of the page.
  page.on('pageerror', (e) => { if (!e.message.endsWith('due to access control checks.')) errors.push(e.message); });
  const { title } = await setup(page, 'on an iPhone');
  await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
  await finishReply(page);
  await page.locator('#draft').fill('I light the lamp.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await finishReply(page);
  await expect(page.locator('.turn')).toHaveCount(2);
  const told = await turnTexts(page);

  // A photo larger than any screen is stored at a size that suits one.
  const photo = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 2400;
    canvas.height = 3200;
    const ctx = canvas.getContext('2d')!, pixels = ctx.createImageData(canvas.width, canvas.height);
    for (let y = 0, i = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++, i += 4) pixels.data.set([128 + 90 * Math.sin(x / 97 + y / 211), 128 + 90 * Math.sin(x / 53 - y / 131), 128 + 90 * Math.cos((x + y) / 77), 255], i);
    }
    ctx.putImageData(pixels, 0, 0);
    return canvas.toDataURL('image/png').split(',')[1]!;
  });
  await openGallery(page);
  const pictures = page.locator('section[aria-labelledby="g-bg"]');
  await pictures.locator('input[type="file"][multiple]').setInputFiles([{ name: 'Harbor Lights.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') }]);
  await expect.poll(() => decodedImages(pictures)).toBeGreaterThan(0);
  expect(await pictures.locator('img').first().evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([1200, 1600]);
  await page.getByRole('button', { name: /^Close/ }).first().click();

  await reloadAndUnlock(page, title);
  expect(await turnTexts(page)).toEqual(told);
  expect(errors).toEqual([]);
});
