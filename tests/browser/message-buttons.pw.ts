import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { APP, PROVIDER, expectSaved, finishReply, reloadAndUnlock, requests, setup, turnTexts } from './support.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const draft = (page: Page) => page.locator('#draft');
const you = (page: Page) => page.locator('.turn .you').allTextContents();

async function send(page: Page, text: string) {
  await draft(page).fill(text);
  await button(page, 'Send message').click();
  await finishReply(page);
  await expectSaved(page);
}
/** Waits for the smooth scroll that shows a menu to end; a click during it would fight the animation. */
const settled = async (page: Page) => {
  let last = -1;
  await expect.poll(async () => { const now = await page.locator('.narrative').evaluate((el) => el.scrollTop); const same = now === last; last = now; return same; }, { intervals: [250] }).toBe(true);
};
/** Requests that asked for narration, without the image picker's. */
const narrations = async (page: Page) => (await requests(page)).filter((b) => String(b.messages[0]!.content).includes('STAY INSIDE THE FICTION.'));
/** Clicks Erase, answers its confirmation and returns the question it asked. */
async function erase(page: Page, accept = true): Promise<string> {
  let asked = '';
  page.once('dialog', (d) => { asked = d.message(); return accept ? d.accept() : d.dismiss(); });
  await button(page, 'Erase last message').click();
  return asked;
}

for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]] as const) {
  test(`message buttons: delete one message at a time its own menu each, and one Retry that takes the draft (${name})`, async ({ browser }) => {
    test.setTimeout(150_000);
    const ctx = await browser.newContext({ viewport, isMobile: name === 'phone', hasTouch: name === 'phone', baseURL: APP });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      const { title } = await setup(page, `buttons ${name}`);
      await send(page, 'I light the lamp.');
      await send(page, 'I open the door.');
      const start = await page.locator('.turn').count();
      const inputs = await you(page);

      // Cancelling changes nothing; then the reply goes, then the input, then the reply before it.
      expect(await erase(page, false)).toContain('Delete the reply');
      await expect(page.locator('.reply-deleted')).toHaveCount(0);
      await erase(page);
      await expect(page.locator('.reply-deleted')).toHaveCount(1);
      expect(await you(page)).toEqual(inputs);
      expect(await erase(page)).toContain('Delete your message');
      await expect(page.locator('.turn')).toHaveCount(start - 1);
      expect(await you(page)).toEqual(inputs.slice(0, -1));
      await expect(page.locator('.reply-deleted')).toHaveCount(0);
      await erase(page);
      await expect(page.locator('.reply-deleted')).toHaveCount(1);
      await page.screenshot({ path: `test-results/message-buttons/${name}-reply-deleted.png`, animations: 'disabled' });
      await expectSaved(page);
      await reloadAndUnlock(page, title);
      await expect(page.locator('.turn')).toHaveCount(start - 1);
      await expect(page.locator('.reply-deleted')).toHaveCount(1);

      // Retry answers the kept input; the deleted turn is in no later request.
      await page.getByTitle('Generate another version of this reply').click();
      await finishReply(page);
      await expect(page.locator('.reply-deleted')).toHaveCount(0);
      const sent = JSON.stringify((await narrations(page)).at(-1));
      expect(sent).toContain('I light the lamp.');
      expect(sent).not.toContain('I open the door.');

      // One Retry button: plain with the box empty, guided with text in it. A failure keeps the text and the reply.
      const texts = await turnTexts(page);
      await draft(page).fill('');
      await expect(button(page, 'Retry last reply')).toHaveText(/Retry$/);
      await draft(page).fill('She refuses, politely.');
      await page.request.post(`${PROVIDER}/__test/fail-next`);
      await button(page, 'Retry + with your text').click();
      await expect(button(page, 'Retry + with your text')).toBeEnabled();
      await expect(draft(page)).toHaveValue('She refuses, politely.');
      expect(await turnTexts(page)).toEqual(texts);
      await page.screenshot({ path: `test-results/message-buttons/${name}-retry-plus.png`, animations: 'disabled' });
      await button(page, 'Retry + with your text').click();
      await finishReply(page);
      await expect(draft(page)).toHaveValue('');
      await expect(page.locator('[aria-label^="Alternative 2 of 2"]')).toBeVisible();
      const guided = (await narrations(page)).at(-1)!.messages;
      expect(guided.at(-3)!.content).toContain('I light the lamp.');
      expect(guided.at(-2)!.role).toBe('assistant');
      expect(guided.at(-1)!.content).toContain('Direction: She refuses, politely.');

      // Each message opens its own menu. Editing the input and retrying answers the new text.
      const n = await page.locator('.turn').count();
      const turn = page.locator('.turn').last();
      const mine = page.getByRole('group', { name: `Actions for your message in turn ${n}`, exact: true });
      const theirs = page.getByRole('group', { name: `Message actions for turn ${n}`, exact: true });
      await turn.locator('.prose').click({ position: { x: 5, y: 5 } });
      await expect(theirs).toBeVisible();
      await expect(mine).toHaveCount(0);
      await settled(page);
      await turn.locator('.you').click();
      await expect(mine).toBeVisible();
      await expect(theirs).toHaveCount(0);
      // Tapping your message leaves it and its whole menu in sight.
      await settled(page);
      await expect(mine).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: `test-results/message-buttons/${name}-input-menu.png`, animations: 'disabled' });
      await mine.getByRole('button', { name: 'Edit', exact: true }).click();
      await expect(page.getByRole('textbox', { name: 'Narration', exact: true })).toHaveCount(0);
      await page.getByRole('textbox', { name: 'Your input', exact: true }).fill('I blow the lamp out.');
      await button(page, 'Save edit').click();
      await expect(turn.locator('.you')).toHaveText('I blow the lamp out.');
      await button(page, 'Retry last reply').click();
      await finishReply(page);
      const edited = JSON.stringify((await narrations(page)).at(-1));
      expect(edited).toContain('I blow the lamp out.');
      expect(edited).not.toContain('I light the lamp.');
      expect(edited).not.toContain('She refuses');

      // The same guidance form from the reply's menu.
      await turn.locator('.prose').click({ position: { x: 5, y: 5 } });
      await theirs.getByRole('button', { name: 'Retry with guidance…', exact: true }).click();
      const form = page.getByLabel('Guidance for the retry');
      await form.fill('Shorter.');
      await page.request.post(`${PROVIDER}/__test/fail-next`);
      await button(page, 'Retry+').click();
      await expect(form).toHaveValue('Shorter.');
      await page.locator('.guide-form').getByRole('button', { name: 'Cancel' }).click();

      // Deleting only the input leaves its reply.
      await turn.locator('.you').focus();
      await page.keyboard.press('Enter');
      page.once('dialog', (d) => d.accept());
      await mine.getByRole('button', { name: 'Delete message', exact: true }).click();
      await expect(turn.locator('.you')).toHaveCount(0);
      await expect(turn.locator('.prose')).toBeVisible();
      await expect(page.locator('.turn')).toHaveCount(n);

      await draft(page).fill('A draft to keep');
      while (await page.locator('.turn').count()) {
        const left = await page.locator('.turn').count() + await page.locator('.turn .prose').count();
        await erase(page);
        await expect.poll(async () => await page.locator('.turn').count() + await page.locator('.turn .prose').count()).toBeLessThan(left);
      }
      await expect(button(page, 'Erase last message')).toBeDisabled();
      await expect(button(page, 'Retry + with your text')).toBeDisabled();
      await expect(draft(page)).toHaveValue('A draft to keep');
      expect(errors).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
}
