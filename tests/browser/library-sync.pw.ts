import { test, expect } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { authoredOpening } from '../../src/core/factory.ts';
import type { Story } from '../../src/core/types.ts';
import { createSampleStory } from '../fixtures.ts';
import { APP, closeSettings, openLibrary, openSettings, portraitPng, signIn, storyCard, syncNow, uniqueMarker } from './support.ts';

const NOT_HERE = 'On your server · not on this device yet', SYNCED = 'This device and server · synced';

/** A phone that has never opened this library. */
async function newPhone(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce', baseURL: APP });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Signed in for the requests below, while nothing of the app is loaded yet.
  expect((await page.request.post(`${APP}/api/login`, { headers: { origin: APP }, data: { passphrase: 'synthetic-browser-passphrase' } })).ok()).toBe(true);
  return { context, page, errors };
}
/** Another device saves this version of a story. */
async function save(page: Page, story: Story, base?: number) {
  expect((await page.request.put(`${APP}/api/plain-stories/${story.id}`, { headers: { origin: APP }, data: { story, ...(base ? { base } : {}) } })).ok()).toBe(true);
}
const story = (title: string, text: string, daysAgo: number): Story => {
  const at = Date.now() - daysAgo * 86_400_000;
  return { ...createSampleStory(), title, turns: [authoredOpening(text, at)], createdAt: at - 86_400_000, updatedAt: at };
};
const open = async (page: Page, title: string) => {
  await storyCard(page, title).getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('.reader-title')).toHaveText(title);
};

test('a new phone lists the whole library at once, and any story opens before the others have arrived', async ({ browser }, info) => {
  const { context, page, errors } = await newPhone(browser);
  const tag = uniqueMarker('NEW'), latest = story(`Latest ${tag}`, 'The latest page.', 1), older = story(`Older ${tag}`, 'An older page.', 2);
  let arrive!: () => void, show!: () => void;
  const latestArrives = new Promise<void>((resolve) => { arrive = resolve; }), imageArrives = new Promise<void>((resolve) => { show = resolve; });
  try {
    const image = 'b'.repeat(32);
    await save(page, { ...older, backgrounds: [{ label: 'Quay', media: image }], scene: { ...older.scene, background: 'Quay' } });
    expect((await page.request.put(`${APP}/api/plain-stories/${older.id}/media/${image}`, { headers: { origin: APP, 'content-type': 'image/png' }, data: portraitPng(3, { width: 80, height: 100 }) })).ok()).toBe(true);
    await save(page, latest);
    await context.route((url) => url.pathname === `/api/plain-stories/${latest.id}`, async (route) => { await latestArrives; await route.continue(); });
    await context.route((url) => url.pathname.endsWith(`/media/${image}`), async (route) => { await imageArrives; await route.continue(); });
    await signIn(page);
    for (const { title } of [latest, older]) await expect(storyCard(page, title)).toContainText(NOT_HERE);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('new-phone.png') });

    // Its text can be read at once. The background appears in the open story when it comes.
    await open(page, older.title);
    await expect(page.locator('.turn')).toContainText('An older page.');
    await expect(page.locator('.bg-layer')).toHaveCount(0);
    show();
    await expect(page.locator('.bg-layer').first()).toHaveAttribute('style', /blob:/);

    await openLibrary(page);
    await expect(storyCard(page, older.title)).toContainText(SYNCED);
    await expect(storyCard(page, latest.title)).toContainText(NOT_HERE);
    arrive();
    await expect(storyCard(page, latest.title)).toContainText(SYNCED);
    expect(errors).toEqual([]);
  } finally {
    arrive(); show();
    await context.close();
  }
});

test('a card says when changes have not been sent, and Reload names what the newer version replaced', async ({ browser }, info) => {
  const { context, page, errors } = await newPhone(browser);
  const first = story(`Quay ${uniqueMarker('SENT')}`, 'The first page.', 1), isStory = (url: URL) => url.pathname === `/api/plain-stories/${first.id}`;
  try {
    await save(page, first);
    await signIn(page);
    await expect(storyCard(page, first.title)).toContainText(SYNCED);
    await open(page, first.title);
    await context.route(isStory, (route) => (route.request().method() === 'PUT' ? route.abort() : route.continue()));
    await openSettings(page, 'Writing');
    await page.getByText('Custom prompts', { exact: true }).click();
    await page.getByLabel(/^Premise/).fill('Written on the phone.');
    await closeSettings(page);
    await openLibrary(page);
    await expect(storyCard(page, first.title)).toContainText('This device and server · changes not sent yet');
    await page.screenshot({ path: info.outputPath('not-sent.png') });

    await save(page, { ...first, turns: [...first.turns, { ...authoredOpening('Played on the computer.', Date.now()), kind: 'action', input: 'I go on.', source: 'api' }], updatedAt: Date.now() }, first.updatedAt);
    await context.unroute(isStory);
    await open(page, first.title);
    await syncNow(page);
    await page.locator('.newer-banner').getByRole('button', { name: 'Reload', exact: true }).click();
    await expect(page.locator('.toast')).toContainText('Your changes to Custom prompts here were replaced by the newer version.');
    await page.screenshot({ path: info.outputPath('replaced.png') });
    await expect(page.locator('.turn')).toContainText(['The first page.', 'Played on the computer.']);
    await openLibrary(page);
    await expect(storyCard(page, first.title)).toContainText(SYNCED);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
