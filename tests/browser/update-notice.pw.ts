import { test, expect } from '@playwright/test';
import type { BrowserContext, Route } from '@playwright/test';
import { APP, setup, signIn } from './support.ts';

const SHOTS = 'test-results/update-notice';
const isIndex = (url: URL) => url.pathname === '/';

/** Serves the page's own update check a newer build; the page itself keeps loading the real one. */
async function serveNewerBuild(context: BrowserContext) {
  const handler = async (route: Route) => {
    if (route.request().resourceType() !== 'fetch') return route.continue();
    const res = await route.fetch();
    const html = (await res.text()).replace(/\/assets\/index-[\w-]+\.js/, '/assets/index-NEWERBUILD0.js');
    await route.fulfill({ response: res, body: html });
  };
  await context.route(isIndex, handler);
  return () => context.unroute(isIndex, handler);
}

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['mobile', { width: 390, height: 844 }],
] as const) {
  test(`${name}: a tab running an older build offers to reload, and the reload clears it`, async ({ browser }) => {
    const context = await browser.newContext({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', baseURL: APP });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      const restore = await serveNewerBuild(context);
      // desktop waits in the library; the phone reads a story, where the banner sits under the reader header
      if (name === 'desktop') await signIn(page); else await setup(page, 'update notice');
      const banner = page.getByTestId('update-banner');
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect(banner).toBeVisible();
      await expect(banner).toContainText('SillyNexus has been updated. Reload to use the new version.');
      await page.screenshot({ path: `${SHOTS}/${name}-update-banner.png`, animations: 'disabled' });

      // The reload loads the build the server really serves: no banner afterwards.
      await restore();
      await Promise.all([page.waitForEvent('load'), banner.getByRole('button', { name: 'Reload', exact: true }).click()]);
      await expect(page.getByRole('button', { name: 'Settings', exact: true }).first()).toBeVisible();
      let checks = 0;
      page.on('requestfinished', (r) => { if (r.resourceType() === 'fetch' && isIndex(new URL(r.url()))) checks += 1; });
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect.poll(() => checks).toBeGreaterThan(0);
      await page.waitForTimeout(300);
      await expect(banner).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
