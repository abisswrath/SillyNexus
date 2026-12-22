import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { APP, PROVIDER, closeSettings, expectSaved, finishReply, openSettings, reloadAndUnlock, requests, setup } from './support.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const say = (page: Page, text: string) => page.request.post(`${PROVIDER}/__test/say`, { data: text, headers: { 'content-type': 'text/plain' } });
const last = async (page: Page) => {
  const body = (await requests(page)).filter((b) => String(b.messages[0]!.content).includes('STAY INSIDE THE FICTION.')).at(-1)!;
  return { all: JSON.stringify(body), system: String(body.messages[0]!.content), newest: String(body.messages.at(-1)!.content), before: String(body.messages.at(-2)?.content) };
};
async function send(page: Page, text: string) {
  await page.locator('#draft').fill(text);
  await button(page, 'Send message').click();
}

for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]] as const) {
  test(`narrator's notes: hidden in the story, sent back once, editable and optional (${name})`, async ({ browser }) => {
    test.setTimeout(150_000);
    const ctx = await browser.newContext({ viewport, isMobile: name === 'phone', hasTouch: name === 'phone', baseURL: APP });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      const { title } = await setup(page, `notes ${name}`);
      // Watch the page while the reply streams: neither the tag nor the plan may flash by.
      await page.evaluate(() => {
        const w = window as unknown as { leaked: string[] };
        w.leaked = [];
        new MutationObserver(() => { const t = document.querySelector('.narrative')?.textContent ?? ''; if (/<\/?(no|hid)|PLAN-/.test(t)) w.leaked.push(t.slice(-80)); })
          .observe(document.body, { subtree: true, childList: true, characterData: true });
      });
      await say(page, 'Rowan hides a key behind his back.\n\n"Nothing to see," he says.\n\n<notes>\nPLAN-A: Rowan confesses at supper.\n</notes>');
      await send(page, 'I look at Rowan.');
      await finishReply(page);
      await expectSaved(page);
      expect(await page.evaluate(() => (window as unknown as { leaked: string[] }).leaked)).toEqual([]);
      const turn = page.locator('.turn').last();
      await expect(turn.locator('.prose')).toContainText('"Nothing to see," he says.');
      await page.screenshot({ path: `test-results/narrator-notes/${name}-reader.png`, animations: 'disabled' });
      const first = await last(page);
      expect(first.system).toContain('## Your notes');
      expect(first.newest).toContain('(none yet)');

      // The plan goes back with the next message, and once more at the end of the reply that wrote it.
      await say(page, 'Supper is quiet.\n\n<notes>PLAN-B: let the silence work.</notes>');
      await send(page, 'I set the table.');
      await finishReply(page);
      const second = await last(page);
      expect(second.newest).toContain('PLAN-A');
      expect(second.all.split('PLAN-A')).toHaveLength(3);
      expect(second.before).toMatch(/"Nothing to see," he says\.\n\n<notes>\nPLAN-A[^<]*<\/notes>$/);

      // It is there to read and change in the editor, and it lasts.
      await expectSaved(page);
      await reloadAndUnlock(page, title);
      await turn.locator('.prose').click({ position: { x: 5, y: 5 } });
      await turn.getByRole('button', { name: 'Edit', exact: true }).click();
      const editor = page.getByRole('textbox', { name: 'Narration', exact: true });
      await expect(editor).toHaveValue(/PLAN-B/);
      await expect(page.getByText('private plan; the reader hides it')).toBeVisible();
      await page.screenshot({ path: `test-results/narrator-notes/${name}-editor.png`, animations: 'disabled' });
      await editor.fill('Supper is quiet.\n\n<notes>PLAN-C: a storm arrives.</notes>');
      await button(page, 'Save edit').click();
      await expect(turn.locator('.prose')).toHaveText('Supper is quiet.');
      await send(page, 'I wait.');
      await finishReply(page);
      const third = await last(page);
      expect(third.newest).toContain('PLAN-C');
      expect(third.all).not.toMatch(/PLAN-[AB]/);

      // Off: nothing about notes is sent, and old ones stay hidden.
      await openSettings(page, 'Writing');
      await page.getByText('Chat settings', { exact: true }).click();
      const toggle = page.getByRole('switch', { name: "Narrator's notes", exact: true });
      await expect(toggle).toBeChecked();
      await page.screenshot({ path: `test-results/narrator-notes/${name}-setting.png`, animations: 'disabled' });
      await toggle.uncheck();
      await closeSettings(page);
      await send(page, 'I leave.');
      await finishReply(page);
      expect((await last(page)).all).not.toMatch(/PLAN-|<notes>/);
      await expect(page.locator('.narrative')).not.toContainText('PLAN-');
      expect(errors).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
}
