import { expect, test } from '@playwright/test';
import type { Story } from '../../src/core/types.ts';
import { createSampleStory } from '../fixtures.ts';
import { APP, expectSaved, finishReply, openSettings, requests, start, storyCard, uniqueMarker } from './support.ts';

test('a Codex of 1,000 entries sends every one a message mentions, and stays quick to edit', async ({ page }) => {
  await start(page);
  const base = createSampleStory(), title = `Atlas ${uniqueMarker('CODEX')}`;
  const codex = Array.from({ length: 1000 }, (_, i) => ({
    ...base.codex[0]!, id: `x_atlas${i}`, slug: `place-${i}`, title: `Place ${i}`, description: '', content: `Nobody forgets place number ${i}.`,
    keywords: [`place ${i}`], pinned: false, writable: false, revealed: true,
  }));
  const story: Story = { ...base, title, updatedAt: Date.now(), codex }, url = `${APP}/api/plain-stories/${story.id}`;
  expect((await page.request.put(url, { headers: { origin: APP }, data: { story } })).ok()).toBe(true);
  await page.reload();
  await storyCard(page, title).getByRole('button', { name: 'Open', exact: true }).click();

  const named = codex.slice(100, 112);
  await page.locator('#draft').fill(named.map((e) => e.title).join(', '));
  await page.getByRole('button', { name: 'Send message' }).click();
  await finishReply(page);
  const sent = JSON.stringify((await requests(page)).at(-1));
  expect(codex.filter((e) => sent.includes(e.content)).map((e) => e.title)).toEqual(named.map((e) => e.title));

  await openSettings(page);
  await page.locator('summary', { hasText: 'Codex & lore' }).click();
  const panel = page.locator('.codex-v2');
  await expect(panel.locator('.codex-entry')).toHaveCount(1000);
  // Only an open entry has its form. With all of them, opening this screen took seconds and each letter half a second.
  expect(await panel.locator('textarea').count()).toBe(0);
  await panel.getByRole('searchbox').fill('Place 987');
  await panel.locator('.codex-entry > summary').click();
  await panel.locator('textarea').fill('The bell of place 987 is cracked.');
  await expectSaved(page);
  await expect.poll(async () => ((await (await page.request.get(url)).json()) as { story: Story }).story.codex[987]!.content).toBe('The bell of place 987 is cracked.');
  expect(((await (await page.request.get(url)).json()) as { story: Story }).story.codex).toHaveLength(1000);
});
