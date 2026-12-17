import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { APP, closeSettings, expectSaved, finishReply, openSettings, reloadAndUnlock, requests, setup } from './support.ts';

const SHOTS = 'test-results/narration-length';
const group = (page: Page) => page.getByRole('group', { name: 'Narration length (paragraphs)' });
async function openStyle(page: Page) {
  await openSettings(page, 'Writing');
  await page.getByText('Play style', { exact: true }).click();
  await expect(group(page)).toBeVisible();
}
/** Sends an action and returns the narration request's system message and newest user message. */
async function play(page: Page, text: string) {
  await closeSettings(page);
  await page.locator('#draft').fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await finishReply(page);
  await expectSaved(page);
  const sent = (await requests(page)).filter((b) => String(b.messages[0]!.content).includes('DO NOT BREAK CHARACTER.')).at(-1)!;
  return { system: String(sent.messages[0]!.content), last: String(sent.messages.at(-1)!.content) };
}

for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]] as const) {
  test(`narration length: the AI decides, or the user types a range (${name})`, async ({ browser }) => {
    test.setTimeout(150_000);
    const ctx = await browser.newContext({ viewport, isMobile: name === 'phone', hasTouch: name === 'phone', baseURL: APP });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      const { title } = await setup(page, `length ${name}`);
      await openStyle(page);
      await group(page).getByText('AI decides').click();
      await expect(page.getByText('The AI fits each reply to the moment')).toBeVisible();
      await group(page).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/${name}-auto.png`, animations: 'disabled' });
      const auto = await play(page, 'I light the lamp.');
      expect(auto.system).toContain('Narration length: you choose it for every reply');
      expect(auto.last).toContain('as many short prose paragraphs as this moment needs');
      expect(auto.last).not.toContain('stop by paragraph');

      await openStyle(page);
      await group(page).getByText('Own range').click();
      const box = page.getByLabel(/^Paragraphs per reply/);
      await box.fill('0-');
      await expect(page.getByRole('alert').filter({ hasText: 'Write a range such as 3-6' })).toBeVisible();
      await box.fill('2 - 8');
      await expect(page.getByRole('alert').filter({ hasText: 'Write a range such as 3-6' })).toHaveCount(0);
      await box.blur();
      await expect(box).toHaveValue('2-8');
      await box.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/${name}-range.png`, animations: 'disabled' });
      const own = await play(page, 'I open the door.');
      expect(own.system).toContain('Narration length: write 2–8 paragraphs');
      expect(own.last).toContain('2–8 short prose paragraphs for this passage; stop by paragraph 8');

      await reloadAndUnlock(page, title);
      await openStyle(page);
      await expect(box).toHaveValue('2-8');
      await group(page).getByText('Short · 1–2').click();
      await expect(box).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
}
