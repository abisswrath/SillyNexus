import { test, expect } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import { PASSWORD, expectSaved, finishReply, lockStory, openLibrary, scanServer, setup, signIn, storyAction, storyCard, syncNow, unlockStory, APP, PROVIDER } from './support.ts';

const fixture = (page: Page, action: string) => page.request.post(`${PROVIDER}/__test/${action}`);
const EDITED = 'Edited on the second synthetic device. You hear the dome turning.';

/** The server's own listing, as the app sees it (titles are clear metadata by design; story text never is). */
async function library(page: Page, title: string) {
  const res = await page.request.get('/api/library', { headers: { origin: APP } });
  expect(res.ok()).toBe(true);
  const body = await res.json() as { stories: Array<{ id: string; title: string; updatedAt: number }>; conflicts: string[] };
  const story = body.stories.find((s) => s.title === title);
  return { story, copies: story ? body.conflicts.filter((n) => n.startsWith(`${story.id}.conflict-`)) : [] };
}

/**
 * The second device edits offline while the first edits online. When the second comes back, its upload finds a
 * newer version and is kept on the server as a conflict copy. Returns the story id.
 */
async function conflictFromOfflineEdit(pa: Page, pb: Page, b: BrowserContext, title: string): Promise<string> {
  const before = (await library(pa, title)).story!;
  await b.setOffline(true);
  await editFirstTurn(pb, 'Edited offline on the second synthetic device.');
  await expectSaved(pb);
  await editFirstTurn(pa, 'Edited online on the first synthetic device.');
  await expectSaved(pa);
  // the first device's change reaches the server by itself
  await expect.poll(async () => (await library(pa, title)).story!.updatedAt, { timeout: 30_000 }).not.toBe(before.updatedAt);
  await b.setOffline(false);
  // reconnecting syncs by itself, although the second device's last sync failed for lack of network
  await expect(pb.getByTestId('stale-banner')).toBeVisible({ timeout: 30_000 });
  await expect(pb.getByTestId('stale-banner')).toContainText('kept there as a conflict copy');
  expect((await library(pa, title)).copies).toHaveLength(1);
  return before.id;
}

async function editFirstTurn(page: Page, text: string) {
  await page.locator('.turn .prose').first().click();
  await page.getByRole('group', { name: 'Message actions for turn 1' }).getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('textbox', { name: 'Narration', exact: true }).fill(text);
  await page.getByRole('button', { name: 'Save edit', exact: true }).click();
  await expect(page.locator('.turn .prose').first()).toHaveText(text);
}

test('two devices: newer-version banner, reload, and a stale streamed reply never overwrites it', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const a = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: APP });
  const b = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: APP });
  const pa = await a.newPage();
  const pb = await b.newPage();
  const errors: string[] = [];
  for (const p of [pa, pb]) p.on('pageerror', (e) => errors.push(e.message));
  try {
    await fixture(pa, 'reset');
    const { title } = await setup(pa, 'two devices');
    await pa.getByRole('button', { name: 'Begin the story', exact: true }).click();
    await finishReply(pa);
    await expectSaved(pa);
    await expect.poll(async () => { await syncNow(pa); return (await scanServer(pa, [title])).found.needle0?.length ?? 0; }, { timeout: 30_000 }).toBeGreaterThan(0);

    // Second device: the story arrives locked and opens with the same password.
    await signIn(pb);
    await expect.poll(async () => { await syncNow(pb); return storyCard(pb, title).count(); }, { timeout: 30_000 }).toBe(1);
    await unlockStory(pb, title);
    await expect(pb.locator('.turn')).toHaveCount(1);
    await editFirstTurn(pb, EDITED);
    await expectSaved(pb);

    // First device is generating against the old version when the newer one arrives.
    await fixture(pa, 'gate');
    await pa.locator('#draft').fill('Generate against the old state');
    await pa.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(pa.locator('.pending-turn .prose')).toContainText('You push');
    const banner = pa.locator('.newer-banner');
    await expect.poll(async () => { await syncNow(pb); await syncNow(pa); return banner.count(); }, { timeout: 30_000 }).toBe(1);
    await expect(banner).toContainText('Reloading stops the reply');
    await pa.screenshot({ path: testInfo.outputPath('desktop-newer-banner.png'), animations: 'disabled' });
    await banner.getByRole('button', { name: 'Reload', exact: true }).click();
    await expect(banner).toHaveCount(0);
    await expect(pa.locator('.pending-turn')).toHaveCount(0);
    await expect(pa.locator('.turn .prose').first()).toHaveText(EDITED);
    await fixture(pa, 'release');
    await pa.waitForTimeout(600);
    await expect(pa.locator('.turn')).toHaveCount(1);
    await expect(pa.locator('.turn .prose').first()).toHaveText(EDITED);
    await expectSaved(pa);
    expect(errors).toEqual([]);
  } finally {
    await fixture(pa, 'release');
    await a.close();
    await b.close();
  }
});

test('two tabs: a stale save offers keep my version, then discard and reopen', async ({ browser }, testInfo) => {
  test.setTimeout(150_000);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: APP });
  const first = await context.newPage();
  const second = await context.newPage();
  const errors: string[] = [];
  for (const p of [first, second]) p.on('pageerror', (e) => errors.push(e.message));
  const SECOND = 'Saved first in the second synthetic tab.';
  const MINE = 'My version from the first synthetic tab.';
  try {
    const { title } = await setup(first, 'two tabs', { opening: 'The original synthetic opening.' });
    await expectSaved(first);
    await second.goto('/');
    await unlockStory(second, title);
    await editFirstTurn(second, SECOND);
    await expectSaved(second);

    await editFirstTurn(first, MINE);
    const stale = first.getByTestId('stale-banner');
    await expect(stale).toBeVisible({ timeout: 20_000 });
    await first.screenshot({ path: testInfo.outputPath('mobile-stale-banner.png'), animations: 'disabled' });
    await stale.getByRole('button', { name: 'Keep my version as a separate story…', exact: true }).click();
    const keep = first.getByRole('dialog', { name: 'Keep my version as a separate story', exact: true });
    await keep.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await keep.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
    await keep.getByRole('button', { name: 'Save as a separate story', exact: true }).click();
    await expect(keep).toHaveCount(0);
    const mine = `${title} (my version)`;
    await expect(stale).toContainText(`saved as “${mine}”`);

    await stale.getByRole('button', { name: 'Discard my changes and reopen', exact: true }).click();
    const reopen = first.getByRole('dialog', { name: `Unlock “${title}”`, exact: true });
    await reopen.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await reopen.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(first.locator('.reader-title')).toHaveText(title);
    await expect(first.locator('.turn .prose').first()).toHaveText(SECOND);
    await lockStory(first, title);
    await unlockStory(first, mine);
    await expect(first.locator('.turn .prose').first()).toHaveText(MINE);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('losing the session saves and locks the open story, then says so', async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: APP });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const CHANGED = 'A change made just before the session expired.';
  try {
    const { title } = await setup(page, 'session loss', { opening: 'The synthetic opening before the session ends.' });
    await editFirstTurn(page, CHANGED);
    // The server forgets this browser's session, as on a restart; the next request is refused.
    const out = await page.request.post('/api/logout', { headers: { origin: APP } });
    expect(out.ok()).toBe(true);
    await syncNow(page);
    await expect(page.getByLabel('Passphrase')).toBeVisible({ timeout: 20_000 });
    await page.getByLabel('Passphrase').fill('synthetic-browser-passphrase');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByText('You were signed out, so the open story was saved and locked.', { exact: true })).toBeVisible();
    await unlockStory(page, title);
    await expect(page.locator('.turn .prose').first()).toHaveText(CHANGED);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('sync after changes: an edit reaches the other device by itself, and a copy of a deleted story can be deleted', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const a = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: APP });
  const b = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: APP });
  const pa = await a.newPage();
  const pb = await b.newPage();
  const errors: string[] = [];
  for (const p of [pa, pb]) p.on('pageerror', (e) => errors.push(e.message));
  const FROM_A = 'Edited on the first synthetic device; nobody pressed Sync now.';
  try {
    const { title } = await setup(pa, 'auto upload', { opening: 'The synthetic opening before any device edits it.' });
    await expectSaved(pa);
    // a new story reaches the server by itself
    await expect.poll(async () => (await library(pa, title)).story?.id ?? '', { timeout: 30_000 }).not.toBe('');
    await signIn(pb);
    await expect.poll(async () => { await syncNow(pb); return storyCard(pb, title).count(); }, { timeout: 30_000 }).toBe(1);
    await unlockStory(pb, title);

    // the first device edits and is never asked to sync; the second only checks the server
    await editFirstTurn(pa, FROM_A);
    await expectSaved(pa);
    const banner = pb.locator('.newer-banner');
    await expect.poll(async () => { await syncNow(pb); return banner.count(); }, { timeout: 30_000 }).toBe(1);
    await banner.getByRole('button', { name: 'Reload', exact: true }).click();
    await expect(pb.locator('.turn .prose').first()).toHaveText(FROM_A);

    // an older client deletes the story but not its conflict copy
    const id = await conflictFromOfflineEdit(pa, pb, b, title);
    const meta = (await library(pa, title)).story!;
    const del = await pa.request.delete(`/api/library/${id}?base=${meta.updatedAt}`, { headers: { origin: APP } });
    expect(del.ok()).toBe(true);

    await lockStory(pa, title);
    await expect.poll(async () => { await syncNow(pa); return storyCard(pa, title).count(); }, { timeout: 30_000 }).toBe(0);
    const section = pa.getByRole('region', { name: 'Sync conflicts', exact: true });
    await expect(section).toContainText('Copy of a deleted story');
    await expect(section).toContainText('its story is no longer in your library');
    await section.getByRole('button', { name: 'Review…', exact: true }).click();
    const dialog = pa.getByRole('dialog', { name: 'Copy of a deleted story', exact: true });
    await expect(dialog).toContainText('cannot be previewed or kept');
    await expect(dialog.getByRole('button', { name: 'Keep as separate story…', exact: true })).toHaveCount(0);
    await pa.screenshot({ path: testInfo.outputPath('desktop-orphan-copy.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: 'Delete this copy…', exact: true }).click();
    const confirm = pa.getByRole('dialog', { name: 'Delete this conflict copy?', exact: true });
    await expect(confirm).toContainText('The copy and its images are permanently removed from the server.');
    await confirm.getByRole('button', { name: 'Delete copy', exact: true }).click();
    await expect(section).toHaveCount(0);
    const res = await pa.request.get('/api/library', { headers: { origin: APP } });
    expect(((await res.json()) as { conflicts: string[] }).conflicts.filter((n) => n.startsWith(`${id}.`))).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await a.close();
    await b.close();
  }
});

test('deleting a story also deletes its conflict copies', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const a = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: APP });
  const b = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: APP });
  const pa = await a.newPage();
  const pb = await b.newPage();
  const errors: string[] = [];
  for (const p of [pa, pb]) p.on('pageerror', (e) => errors.push(e.message));
  try {
    const { title } = await setup(pa, 'delete with copies', { opening: 'The synthetic opening of a story that will be deleted.' });
    await expectSaved(pa);
    await expect.poll(async () => (await library(pa, title)).story?.id ?? '', { timeout: 30_000 }).not.toBe('');
    await signIn(pb);
    await expect.poll(async () => { await syncNow(pb); return storyCard(pb, title).count(); }, { timeout: 30_000 }).toBe(1);
    await unlockStory(pb, title);
    const id = await conflictFromOfflineEdit(pa, pb, b, title);

    await lockStory(pa, title);
    const section = pa.getByRole('region', { name: 'Sync conflicts', exact: true });
    await expect.poll(async () => { await syncNow(pa); return section.count(); }, { timeout: 30_000 }).toBe(1);
    await expect(section).toContainText(`Copy of “${title}”`);
    await openLibrary(pa);
    await (await storyAction(storyCard(pa, title), 'Delete…')).click();
    const confirm = pa.getByRole('dialog', { name: `Delete “${title}”?`, exact: true });
    await expect(confirm).toContainText('together with its sync conflict copy');
    await pa.screenshot({ path: testInfo.outputPath('mobile-delete-with-copy.png'), animations: 'disabled' });
    await confirm.getByRole('button', { name: 'Delete story', exact: true }).click();
    await expect(storyCard(pa, title)).toHaveCount(0);
    await expect(section).toHaveCount(0);
    const res = await pa.request.get('/api/library', { headers: { origin: APP } });
    const body = (await res.json()) as { stories: Array<{ id: string }>; conflicts: string[] };
    expect(body.stories.some((s) => s.id === id)).toBe(false);
    expect(body.conflicts.filter((n) => n.startsWith(`${id}.`))).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await a.close();
    await b.close();
  }
});
