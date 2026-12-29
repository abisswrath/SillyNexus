import { test, expect } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { APP, lockStory, setup, signIn, storyCard, syncNow } from './support.ts';

const SHOTS = 'test-results/first-run';
/** The two lists of stories the server keeps: protected ones and those without a password. */
const LISTS = ['/api/library', '/api/plain-stories'] as const;

const invitation = (page: Page) => page.getByRole('heading', { name: 'Start your first story', exact: true });
const looking = (page: Page) => page.getByRole('status').filter({ hasText: 'Looking for your stories on the server' });

/** The tests of one worker share a server, so the stories of earlier ones are still on it. */
async function emptyServer(browser: Browser) {
  const context = await browser.newContext({ baseURL: APP });
  const page = await context.newPage(), headers = { origin: APP };
  try {
    await signIn(page);
    for (const list of LISTS) {
      const { stories } = await (await page.request.get(list, { headers })).json() as { stories: { id: string; updatedAt: number }[] };
      for (const s of stories) expect((await page.request.delete(`${list}/${s.id}?base=${s.updatedAt}`, { headers })).ok()).toBe(true);
    }
  } finally {
    await context.close();
  }
}

/** Holds back the answers of these lists. The result lets those of one of them through. */
async function hold(context: BrowserContext, lists: readonly string[]) {
  const free = new Map<string, () => void>();
  for (const list of lists) {
    const gate = new Promise<void>((resolve) => { free.set(list, resolve); });
    await context.route((url) => url.pathname === list, async (route) => {
      if (route.request().method() === 'GET') await gate;
      await route.continue();
    });
  }
  return (list: string) => free.get(list)!();
}

test('an empty server invites to a first story once both lists have answered, and never when it does not answer', async ({ browser }) => {
  await emptyServer(browser);
  for (const last of LISTS) {
    const context = await browser.newContext({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true, baseURL: APP });
    const page = await context.newPage();
    const release = await hold(context, [last]);
    try {
      await signIn(page);
      await expect(looking(page)).toBeVisible();
      // Long enough for the other list to arrive and be shown.
      await page.waitForTimeout(500);
      await expect(invitation(page)).toHaveCount(0);
      release(last);
      await expect(invitation(page)).toBeVisible();
      await expect(looking(page)).toHaveCount(0);
    } finally {
      release(last);
      await context.close();
    }
  }

  const context = await browser.newContext({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true, baseURL: APP });
  const page = await context.newPage();
  const lists = (url: URL) => LISTS.some((list) => url.pathname === list);
  try {
    await context.route(lists, (route) => route.abort());
    await signIn(page);
    await expect(page.getByText('Your SillyNexus server is not answering')).toBeVisible();
    await expect(invitation(page)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `${SHOTS}/not-answering.png`, animations: 'disabled' });
    await context.unroute(lists);
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(invitation(page)).toBeVisible();
    await expect(page.getByText('Your SillyNexus server is not answering')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['mobile', { width: 390, height: 844 }],
] as const) {
  test(`${name}: a new device shows the story form only after the server's story lists, and it stays put`, async ({ browser }) => {
    await emptyServer(browser);
    // The server holds one story, created and synced from another device.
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
    const release = await hold(context, LISTS);
    const form = page.locator('#library-new form');
    // While a list is pending, the empty local library must not be presented as a first run.
    const waits = async () => {
      await expect(looking(page)).toBeVisible();
      await page.waitForTimeout(500);
      await expect(invitation(page)).toHaveCount(0);
      await expect(form).toHaveCount(0);
      await expect(looking(page)).toBeVisible();
    };
    try {
      await signIn(page);
      await waits();
      await page.screenshot({ path: `${SHOTS}/${name}-waiting.png`, animations: 'disabled' });
      release('/api/plain-stories');
      await waits();

      release('/api/library');
      await expect(form).toHaveCount(1);
      await expect(invitation(page)).toHaveCount(0);
      await page.getByRole('button', { name: 'New story', exact: true }).click();
      await expect(form.getByRole('heading', { name: 'New story', exact: true })).toBeVisible();
      const node = await form.elementHandle();
      await form.getByLabel('Title', { exact: true }).fill('Typed while settling');
      await page.waitForTimeout(500);
      expect(await node!.evaluate((n) => n.isConnected)).toBe(true);
      await expect(form.getByLabel('Title', { exact: true })).toHaveValue('Typed while settling');
      await expect(looking(page)).toHaveCount(0);
    } finally {
      for (const list of LISTS) release(list);
      await context.close();
    }
  });
}
