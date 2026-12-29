import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { authoredOpening } from '../../src/core/factory.ts';
import type { Story, Turn } from '../../src/core/types.ts';
import { createSampleStory } from '../fixtures.ts';
import { APP, connect, createStory, finishReply, lockStory, openLibrary, PASSWORD, signIn, uniqueMarker } from './support.ts';

const HOUR = 3_600_000, DAY = 24 * HOUR;

/** Stories already on the server, as another device would have left them. */
async function seed(page: Page, tag: string, title: string, o: { played?: number; replies?: number; text?: number; world?: number; created: number }): Promise<string> {
  const base = createSampleStory();
  const reply = (i: number): Turn => ({ ...authoredOpening('Rain falls. '.repeat((o.text ?? 40) / 4), o.played! - i * HOUR), kind: 'action', input: 'I look around.', source: 'api' });
  const story: Story = { ...base, title: `${title} ${tag}`, premise: 'A synthetic harbour. '.repeat((o.world ?? 100) / 5), createdAt: o.created, updatedAt: Date.now(),
    turns: [...base.turns, ...(o.played ? Array.from({ length: o.replies ?? 1 }, (_, i) => reply((o.replies ?? 1) - 1 - i)) : [])] };
  expect((await page.request.put(`${APP}/api/plain-stories/${story.id}`, { headers: { origin: APP }, data: { story } })).ok()).toBe(true);
  return story.id;
}

for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 360, height: 800 }]] as const) {
  test(`${name}: played stories come first by date and the whole library sorts both ways`, async ({ browser }, info) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', reducedMotion: 'reduce', baseURL: APP });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const tag = uniqueMarker('ORDER');
    const recent = page.getByRole('region', { name: 'Continue playing', exact: true });
    const all = page.getByRole('region', { name: 'All stories', exact: true });
    // Other tests share this server, so only the order among these stories counts.
    const names = async (list: string[]) => list.filter((t) => t.includes(tag)).map((t) => t.slice(0, t.indexOf(tag)).trim());
    const recentNames = async () => {
      const more = recent.getByRole('button', { name: /^Show all/ });
      if (await more.count() && await more.isVisible()) await more.click();
      return names(await recent.locator('strong').allTextContents());
    };
    const allNames = async () => names(await all.locator('.library-book-title').allTextContents());
    const sortBy = (label: string) => all.getByRole('combobox', { name: /^Sort by/ }).selectOption({ label });
    const reverse = all.getByTitle('Reverse the order');
    try {
      const now = Date.now();
      await signIn(page);
      await seed(page, tag, 'Chapter 10', { played: now - 3 * DAY, replies: 1, text: 8000, created: now - 9 * DAY });
      await seed(page, tag, 'Chapter 2', { played: now - HOUR, replies: 4, text: 80, created: now - 8 * DAY });
      await seed(page, tag, 'Beta', { played: now - 40 * DAY, replies: 2, text: 400, created: now - 60 * DAY });
      const untouched = await seed(page, tag, 'Atlas', { world: 60_000, created: now - DAY });
      await connect(page);
      await page.reload();
      await expect.poll(allNames).toEqual(['Atlas', 'Beta', 'Chapter 2', 'Chapter 10']);
      const card = (title: string) => all.locator('.library-book').filter({ hasText: `${title} ${tag}` });

      // When a story was played is only known once it has arrived, and the list is there before that.
      await expect.poll(recentNames).toEqual(['Chapter 2', 'Chapter 10', 'Beta']);
      await expect(card('Atlas')).toContainText('Not played yet · ~');
      await expect(card('Chapter 10')).toContainText('Played 3 days ago · 2 turns');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

      await expect(reverse).toContainText('A to Z');
      await reverse.click();
      expect(await allNames()).toEqual(['Chapter 10', 'Chapter 2', 'Beta', 'Atlas']);
      await sortBy('Story size (tokens)');
      await expect(reverse).toContainText('Largest first');
      expect(await allNames()).toEqual(['Atlas', 'Chapter 10', 'Beta', 'Chapter 2']);
      await reverse.click();
      expect(await allNames()).toEqual(['Chapter 2', 'Beta', 'Chapter 10', 'Atlas']);
      await sortBy('Turns');
      expect(await allNames()).toEqual(['Chapter 2', 'Beta', 'Chapter 10', 'Atlas']);
      await sortBy('Date created');
      expect(await allNames()).toEqual(['Atlas', 'Chapter 2', 'Chapter 10', 'Beta']);
      await sortBy('Last played');
      await reverse.click();
      expect(await allNames()).toEqual(['Beta', 'Chapter 10', 'Chapter 2', 'Atlas']);
      await page.reload();
      await expect.poll(allNames).toEqual(['Beta', 'Chapter 10', 'Chapter 2', 'Atlas']);
      await expect(all.getByRole('combobox', { name: /^Sort by/ })).toHaveValue('played');

      // Playing moves a story up. Looking at it does not.
      await card('Beta').getByRole('button', { name: 'Open', exact: true }).click();
      await expect(page.locator('.reader-title')).toHaveText(`Beta ${tag}`);
      await openLibrary(page);
      expect((await recentNames())[0]).toBe('Chapter 2');
      await recent.getByRole('button').filter({ hasText: `Beta ${tag}` }).click();
      await page.locator('#draft').fill('I listen.');
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await finishReply(page);
      await openLibrary(page);
      await expect.poll(recentNames).toEqual(['Beta', 'Chapter 2', 'Chapter 10']);
      await expect(card('Beta')).toContainText('Played today · 4 turns');

      // A protected story takes its place in both lists and still asks for its password.
      const secret = `Dusk ${tag}`;
      await createStory(page, { title: secret });
      await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
      await finishReply(page);
      await lockStory(page, secret);
      expect((await recentNames())[0]).toBe('Dusk');
      expect(await allNames()).toEqual(['Chapter 10', 'Chapter 2', 'Beta', 'Dusk', 'Atlas']);
      await expect(recent).toContainText('Played today · 1 turn · locked');
      await recent.getByRole('button', { name: `Continue “${secret}”`, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: `Unlock “${secret}”`, exact: true });
      await dialog.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await dialog.getByRole('button', { name: 'Unlock', exact: true }).click();
      await expect(page.locator('.reader-title')).toHaveText(secret);
      await openLibrary(page);
      await page.screenshot({ path: info.outputPath(`library-${name}.png`), animations: 'disabled' });

      // A library saved before this version gets its numbers without opening or changing any story.
      const rows = (strip: boolean) => page.evaluate(async ([id, clear]) => {
        const db = await new Promise<IDBDatabase>((ok, bad) => { const r = indexedDB.open('sillynexus-local-stories'); r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error); });
        try {
          return await new Promise<{ json: string; tokens?: number }>((ok, bad) => {
            const tx = db.transaction('stories', 'readwrite'), store = tx.objectStore('stories'), get = store.get(id);
            let out: { json: string; tokens?: number };
            get.onsuccess = () => {
              const row = get.result as { json: string; meta: Record<string, unknown> };
              out = { json: row.json, tokens: row.meta.tokens as number };
              if (clear) { for (const key of ['tokens', 'used', 'playedAt']) delete row.meta[key]; store.put(row); }
            };
            tx.oncomplete = () => ok(out); tx.onerror = () => bad(tx.error);
          });
        } finally { db.close(); }
      }, [untouched, strip] as const);
      const before = await rows(true);
      expect((await rows(false)).tokens).toBeUndefined();
      await page.reload();
      await expect(card('Atlas')).toContainText('Not played yet · ~');
      expect(await rows(false)).toEqual(before);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
