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
/** Clicks Erase, answers its confirmation and returns the question it asked. */
async function erase(page: Page, accept = true): Promise<string> {
  let asked = '';
  page.once('dialog', (d) => { asked = d.message(); return accept ? d.accept() : d.dismiss(); });
  await button(page, 'Erase last message').click();
  return asked;
}

for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]] as const) {
  test(`message buttons: delete one message at a time and keep the guidance of a failed retry (${name})`, async ({ browser }) => {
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
      await button(page, 'Retry +').waitFor();
      await page.getByTitle('Generate another version of this reply').click();
      await finishReply(page);
      await expect(page.locator('.reply-deleted')).toHaveCount(0);
      const sent = JSON.stringify((await requests(page)).filter((b) => JSON.stringify(b).includes('DO NOT BREAK CHARACTER.')).at(-1));
      expect(sent).toContain('I light the lamp.');
      expect(sent).not.toContain('I open the door.');

      // A failed guided retry gives the guidance back and changes neither the reply nor the ordinary draft.
      const texts = await turnTexts(page);
      await draft(page).fill('A draft to keep');
      await button(page, 'Retry +').click();
      await draft(page).fill('She refuses, politely.');
      await page.request.post(`${PROVIDER}/__test/fail-next`);
      await button(page, 'Generate guided retry').click();
      await expect(button(page, 'Generate guided retry')).toBeEnabled();
      await expect(draft(page)).toHaveValue('She refuses, politely.');
      expect(await turnTexts(page)).toEqual(texts);
      await button(page, 'Generate guided retry').click();
      await finishReply(page);
      await expect(draft(page)).toHaveValue('A draft to keep');
      await expect(page.locator('[aria-label^="Alternative 2 of 2"]')).toBeVisible();

      // The same from the message menu.
      await button(page, 'More actions for turn ' + await page.locator('.turn').count()).click();
      await button(page, 'Retry with guidance…').click();
      const form = page.getByLabel('Guidance for the retry');
      await form.fill('Shorter.');
      await page.request.post(`${PROVIDER}/__test/fail-next`);
      await button(page, 'Retry+').click();
      await expect(form).toHaveValue('Shorter.');
      await page.locator('.guide-form').getByRole('button', { name: 'Cancel' }).click();

      // Guided retry does not stay open once there is nothing left to retry.
      await button(page, 'Retry +').click();
      while (await page.locator('.turn').count()) {
        const left = await page.locator('.turn').count() + await page.locator('.turn .prose').count();
        await erase(page);
        await expect.poll(async () => await page.locator('.turn').count() + await page.locator('.turn .prose').count()).toBeLessThan(left);
      }
      await expect(button(page, 'Erase last message')).toBeDisabled();
      await expect(page.locator('.retry-banner')).toHaveCount(0);
      await expect(draft(page)).toHaveValue('A draft to keep');
      expect(errors).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
}
