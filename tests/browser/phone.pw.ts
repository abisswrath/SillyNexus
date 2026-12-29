import { expect, test, type Page } from '@playwright/test';
import { createPlainStory, finishReply, PROVIDER, start, storyAction, storyCard, uniqueMarker } from './support.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const panel = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const library = (page: Page) => page.getByTestId('story-list');
/** Steps back before Back leaves the app. */
const steps = (page: Page) => page.evaluate(() => (history.state as { back?: number } | null)?.back ?? 0);

test.use({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

test('phone: Back closes what is on top, then the story, and leaves the app only from the Library', async ({ page }) => {
  await start(page);
  const title = uniqueMarker('BACK');
  const open = await createPlainStory(page, title, 'The bell rings.');
  const settings = panel(page, 'Story settings'), models = panel(page, 'Models'), reader = page.locator('.reader');
  // Nor does pulling the page down, which reloads it in Chrome.
  await expect(page.locator('body')).toHaveCSS('overscroll-behavior-y', 'none');

  // The list of models opens over the settings, so one step closes only the models.
  await button(page, 'Settings').click();
  await page.locator('.model-card').first().click();
  await expect(models).toBeVisible();
  await page.goBack();
  await expect(models).toHaveCount(0);
  await expect(settings).toBeVisible();
  await page.goBack();
  await expect(settings).toHaveCount(0);
  await expect(reader).toBeVisible();

  // Something closed with its own button does not wait in the history for another step.
  await button(page, 'Quick commands').click();
  await button(page, 'Quick commands').click();
  await button(page, 'Settings').click();
  await button(page, 'Close Story settings').click();
  await expect.poll(() => steps(page)).toBe(1);
  await page.goBack();
  await expect(reader).toHaveCount(0);
  await expect(library(page)).toBeVisible();
  expect(await steps(page)).toBe(0);

  // In the Library: a dialog, and another section.
  await (await storyAction(storyCard(page, title), 'Delete…')).click();
  await expect(panel(page, `Delete “${title}”?`)).toContainText('from this device, from your server and from every other device');
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(storyCard(page, title)).toBeVisible();
  await button(page, 'Characters').click();
  await expect(library(page)).toHaveCount(0);
  await page.goBack();
  await expect(library(page)).toBeVisible();

  // A reload closes the story, and its steps go with it.
  await open();
  await button(page, 'Settings').click();
  await expect.poll(() => steps(page)).toBe(2);
  await page.reload();
  await expect(storyCard(page, title)).toBeVisible();
  await expect.poll(() => steps(page)).toBe(0);
  await open();
  await page.goBack();
  await expect(library(page)).toBeVisible();
});

test('phone: Back never throws away the reply being written', async ({ page }) => {
  await start(page);
  await createPlainStory(page, uniqueMarker('BACKBUSY'), 'The bell rings.');
  const fixture = (action: string) => page.request.post(`${PROVIDER}/__test/${action}`);
  await fixture('gate');
  try {
    await button(page, 'Continue').click();
    await expect(page.locator('.pending-turn .prose')).toContainText('You push');
    for (let i = 0; i < 2; i++) {
      await page.goBack();
      await expect(page.locator('.toast').filter({ hasText: 'The narrator is still writing.' }).nth(i)).toBeVisible();
    }
  } finally { await fixture('release'); }
  await finishReply(page);
  await expect(page.locator('.turn')).toHaveCount(2);
  await page.goBack();
  await expect(library(page)).toBeVisible();
});

test('phone: no field is so small that Safari zooms in on it', async ({ page }) => {
  const small = () => page.evaluate(() => [...document.querySelectorAll('input:not([type=checkbox], [type=radio], [type=range], [type=file]), textarea, select')]
    .filter((field) => parseFloat(getComputedStyle(field).fontSize) < 16)
    .map((field) => field.getAttribute('aria-label') ?? field.closest('label')?.textContent?.slice(0, 60) ?? field.id));
  await start(page);
  await button(page, 'New story').click();
  await expect(button(page, 'Create story')).toBeVisible();
  expect(await small()).toEqual([]);
  await createPlainStory(page, uniqueMarker('FIELDS'), 'The bell rings.');
  expect(await small()).toEqual([]);
  await button(page, 'Settings').click();
  for (const tab of await panel(page, 'Story settings').getByRole('tab').all()) {
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await page.evaluate(() => { for (const more of document.querySelectorAll('details')) more.open = true; });
    expect(await small(), await tab.innerText()).toEqual([]);
  }
});

test('phone on its side: nothing you press or read sits under the notch or the round corners', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await start(page);
  await page.evaluate(() => { for (const side of ['left', 'right']) document.documentElement.style.setProperty(`--safe-${side}`, '40px'); });
  const hidden = (within: string) => page.locator(within).evaluate((area) => [...area.querySelectorAll('button, input, textarea, h1, h2, p')].filter((el) => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && !el.closest('[role=tablist]') && (box.left < 40 || box.right > innerWidth - 40);
  }).map((el) => el.getAttribute('aria-label') ?? el.textContent?.slice(0, 40)));
  expect(await hidden('.app')).toEqual([]);
  await createPlainStory(page, uniqueMarker('SIDE'), 'The bell rings.');
  expect(await hidden('.app')).toEqual([]);
  await button(page, 'Settings').click();
  expect(await hidden('.drawer')).toEqual([]);
});
