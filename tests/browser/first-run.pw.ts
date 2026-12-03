import { test, expect } from '@playwright/test';
import { APP, lockStory, setup, signIn, storyCard, syncNow } from './support.ts';

const SHOTS = 'test-results/first-run';

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['mobile', { width: 390, height: 844 }],
] as const) {
  test(`${name}: a new device shows the story form only after the server's story list, and it stays put`, async ({ browser }) => {
    // The server holds at least one story, created and synced from another device.
    const first = await browser.newContext({ viewport, baseURL: APP });
    try {
      const page = await first.newPage();
      const { title } = await setup(page, `first-run-${name}`);
      await lockStory(page, title);
      await syncNow(page);
      await expect(storyCard(page, title)).toContainText('This device and server', { timeout: 30_000 });
    } finally {
      await first.close();
    }

    const context = await browser.newContext({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', baseURL: APP });
    const page = await context.newPage();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let listings = 0;
    await context.route((url) => url.pathname === '/api/library', async (route) => {
      if (route.request().method() === 'GET' && listings++ === 0) await gate;
      await route.continue();
    });
    const form = page.locator('#library-new form');
    try {
      await signIn(page);
      // While the server's list is pending, the empty local library must not be presented as a first run.
      await expect(page.getByRole('button', { name: 'Settings', exact: true }).first()).toBeVisible();
      await page.waitForTimeout(500);
      await expect(page.getByRole('heading', { name: 'Start your first story', exact: true })).toHaveCount(0);
      await expect(form).toHaveCount(0);
      await expect(page.getByRole('status').filter({ hasText: 'Looking for your stories on the server' })).toBeVisible();
      await page.screenshot({ path: `${SHOTS}/${name}-waiting.png`, animations: 'disabled' });

      release();
      await expect(form).toHaveCount(1);
      await page.getByRole('button', { name: 'New story', exact: true }).click();
      await expect(form.getByRole('heading', { name: 'New story', exact: true })).toBeVisible();
      const node = await form.elementHandle();
      await form.getByLabel('Title', { exact: true }).fill('Typed while settling');
      await page.waitForTimeout(500);
      expect(await node!.evaluate((n) => n.isConnected)).toBe(true);
      await expect(form.getByLabel('Title', { exact: true })).toHaveValue('Typed while settling');
      await expect(page.getByRole('status').filter({ hasText: 'Looking for your stories on the server' })).toHaveCount(0);
    } finally {
      release();
      await context.close();
    }
  });
}
