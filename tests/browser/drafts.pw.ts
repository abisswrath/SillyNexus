import { expect, test, type Page } from '@playwright/test';
import { createPlainStory, finishReply, lockStory, openLibrary, openNewStory, scanBrowser, setup, signIn, start, storyCard, uniqueMarker, unlockStory } from './support.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const draft = (page: Page) => page.locator('#draft');

test('what you are typing waits while you visit the Library or reload, until it is sent', async ({ page }) => {
  await start(page);
  const open = await createPlainStory(page, uniqueMarker('DRAFT'), 'The bell rings.');
  const other = uniqueMarker('OTHER');
  await draft(page).fill('I look for the ringer.');
  await openLibrary(page);

  // Another story has its own text, and the New story form waits as well.
  const form = await openNewStory(page);
  await form.getByLabel('Title', { exact: true }).fill('Half an idea');
  await form.getByLabel(/^Premise/).fill('A lighthouse that nobody lit.');
  await button(page, 'Characters').first().click();
  await expect(form).toHaveCount(0);
  await button(page, 'Library').first().click();
  await expect(form.getByLabel('Title', { exact: true })).toHaveValue('Half an idea');
  await expect(form.getByLabel(/^Premise/)).toHaveValue('A lighthouse that nobody lit.');
  await createPlainStory(page, other, 'The lamp is out.');
  await expect(draft(page)).toHaveValue('');
  await openLibrary(page);
  await expect(form).toHaveCount(0);

  await open();
  await expect(draft(page)).toHaveValue('I look for the ringer.');
  await page.reload();
  await open();
  await expect(draft(page)).toHaveValue('I look for the ringer.');

  // On a computer the key that sends is next to Send. Enter alone starts a new line.
  await expect(page.locator('.send-hint')).toHaveText('Ctrl + Enter');
  await draft(page).press('End');
  await page.keyboard.press('Enter');
  await expect(draft(page)).toHaveValue('I look for the ringer.\n');
  await page.keyboard.press('Control+Enter');
  await finishReply(page);
  await expect(page.locator('.turn .you')).toHaveText('I look for the ringer.');
  await expect(draft(page)).toHaveValue('');
  await page.reload();
  await open();
  await expect(draft(page)).toHaveValue('');
});

test('text typed in a story with a password never reaches the browser storage, and Lock forgets it', async ({ page }) => {
  const { title } = await setup(page, 'draft');
  const secret = uniqueMarker('SECRET');
  await draft(page).fill(secret);
  await openLibrary(page);
  await storyCard(page, title).getByRole('button', { name: `Return to “${title}”`, exact: true }).click();
  await expect(draft(page)).toHaveValue(secret);
  expect((await scanBrowser(page, [secret])).hits).toEqual([]);
  await lockStory(page, title);
  await unlockStory(page, title);
  await expect(draft(page)).toHaveValue('');
});

test('without a key, the error opens the connection settings and keeps what was typed', async ({ page }) => {
  await signIn(page);
  await createPlainStory(page, uniqueMarker('NOKEY'), 'The bell rings.');
  await draft(page).fill('I look for the ringer.');
  await button(page, 'Send message').click();
  await page.getByRole('alert').getByRole('button', { name: 'Open connection settings', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Connection', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel(/^API key/)).toBeVisible();
  await expect(draft(page)).toHaveValue('I look for the ringer.');
});
