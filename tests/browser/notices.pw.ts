import { test, expect } from '@playwright/test';
import { finishReply, PROVIDER, setup } from './support.ts';

for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['laptop', { width: 1280, height: 720 }], ['phone', { width: 390, height: 844 }]] as const) {
  test(`${name}: a notice covers nothing you need to go on playing`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await setup(page, `notice ${name}`, { opening: 'The lamp is lit.' });
    // An answer the picture picker cannot use brings a long notice.
    await page.request.post(`${PROVIDER}/__test/media-reply`, { data: 'Not the expected answer.' });
    try {
      await page.locator('#draft').fill('I wait.');
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await finishReply(page);
      await expect(page.locator('.toast')).toHaveCount(1);
      const covered = await page.evaluate(() => {
        const notice = document.querySelector('.toast')!.getBoundingClientRect();
        const last = [...document.querySelectorAll('.turn .turn-actions')].at(-1);
        return Object.entries({ composer: document.querySelector('.director'), header: document.querySelector('.reader-bar'), 'reply buttons': last }).filter(([, el]) => {
          const box = el!.getBoundingClientRect();
          return notice.left < box.right && box.left < notice.right && notice.top < box.bottom && box.top < notice.bottom;
        }).map(([what]) => what);
      });
      expect(covered).toEqual([]);
    } finally {
      await page.request.post(`${PROVIDER}/__test/reset`);
    }
  });
}
