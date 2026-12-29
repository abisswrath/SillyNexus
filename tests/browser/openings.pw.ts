import { expect, test, type Page } from '@playwright/test';
import type { ChatBody, Story } from '../../src/core/types.ts';
import { connect, expectSaved, openSettings, PROVIDER, requests, start } from './support.ts';

const premise = 'A bell rings in an empty clock workshop.';
const openings = [
  { title: 'The brass latch', narration: 'Three knocks shake the shutter.', scene: { time: 'dawn', scenery: 'hall' }, present: ['Ada'] },
  { title: 'The copper roof', narration: 'Tin tiles shift underfoot. ' + 'Somebody is turning the great wheel below. '.repeat(7), scene: { time: 'night', scenery: 'rooftops' }, present: [] },
  { title: 'The parcel', narration: 'A parcel wrapped in waxed paper waits on the bench.' },
];
const openingPrompt = 'Begin as the first chime fades.';
const chooser = (page: Page) => page.getByRole('list', { name: 'Choose an opening', exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const labCard = (page: Page, title: string) => page.getByTestId('lab-card').filter({ hasText: title }).getByRole('button', { name: 'Open', exact: true });

async function openSynthetic(page: Page, title: string, choices = openings) {
  await start(page);
  const story = {
    title, premise, scene: { time: 'dusk', scenery: 'woods' }, prompts: { opening: openingPrompt },
    play: { model: 'synthetic-cheap', media: { enabled: true }, streaming: false },
    cast: [{ name: 'Ada', isPlayer: true, present: true }], openings: choices,
  };
  await page.getByTestId('lab-file').setInputFiles({
    name: 'workshop.story.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'sillynexus.story', version: 2, story })),
  });
  const dialog = page.getByRole('dialog', { name: 'Import stories', exact: true });
  await dialog.getByRole('button', { name: 'Import into lab', exact: true }).click();
  await dialog.getByTestId('import-done').click();
  await labCard(page, title).click();
  await expect(page.getByRole('heading', { name: 'Choose an opening' })).toBeVisible();
  const labs = await (await page.request.get('/api/lab')).json() as { stories: Array<{ id: string; title: string }> };
  const id = labs.stories.find((s) => s.title === title)!.id;
  await page.request.post(`${PROVIDER}/__test/reset`);
  return async () => {
    const r = await page.request.get(`/api/lab/${id}`);
    expect(r.ok()).toBe(true);
    return (await r.json() as { story: Story }).story;
  };
}

async function undo(page: Page) {
  await openSettings(page);
  await page.getByRole('tab', { name: 'History', exact: true }).click();
  await button(page, 'Undo last turn').click();
  await expect(page.getByRole('dialog', { name: 'Story settings', exact: true })).toHaveCount(0);
}

test.use({ reducedMotion: 'reduce' });

test('choosing, switching and reopening cost no requests; the inspector, Retry, Undo and generate use the right history', async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const title = 'The clock workshop';
  const stored = await openSynthetic(page, title);
  const modelCalls: string[] = [];
  page.on('request', (r) => { if (new URL(r.url()).pathname === '/api/generate') modelCalls.push(r.method()); });
  const cards = chooser(page).getByRole('button');
  await expect(cards).toHaveCount(3);
  await expect(page.getByText(premise, { exact: true })).toBeVisible();
  for (const [i, o] of openings.entries()) await expect(cards.nth(i)).toHaveAccessibleName(o.title);
  const second = openings[1]!;
  await expect(cards.nth(1)).toHaveAccessibleDescription(`${second.narration.slice(0, 240).trimEnd()}…`);
  await page.screenshot({ path: info.outputPath('desktop-chooser.png'), animations: 'disabled' });

  await cards.first().focus();
  await page.keyboard.press('Tab');
  await expect(cards.nth(1)).toBeFocused();
  await page.keyboard.press('Enter');
  const turn = page.getByRole('article', { name: 'Turn 1', exact: true });
  const label = (i: number) => turn.getByText(`Authored opening · ${openings[i]!.title}`, { exact: true });
  await expect(label(1)).toBeVisible();
  await expect(turn).toBeFocused();
  await expect(turn.locator('.prose')).toHaveText(second.narration.trim());
  await expect(page.getByRole('img', { name: 'Scene: rooftops at night' }).first()).toBeAttached();
  await expectSaved(page);
  await expect.poll(async () => (await stored()).cast.map((c) => c.present)).toEqual([false]);

  await page.reload();
  await connect(page); // The browser key is deliberately volatile.
  await labCard(page, title).click();
  await expect(label(1)).toBeVisible();
  await expect(turn.locator('.swipe-n')).toHaveText('2/3');
  await button(page, 'Next alternative').click();
  await expect(label(2)).toBeVisible();
  await expect(page.getByRole('img', { name: 'Scene: woods at dusk' }).first()).toBeAttached();
  await expectSaved(page);
  await expect.poll(async () => (await stored()).cast.map((c) => c.present)).toEqual([true]);
  await button(page, 'Previous alternative').click();
  await button(page, 'Previous alternative').click();
  await expect(label(0)).toBeVisible();
  await expect(page.getByRole('img', { name: 'Scene: hall at dawn' }).first()).toBeAttached();
  await expect(turn.locator('.prose')).toHaveText(openings[0]!.narration);
  expect(modelCalls).toEqual([]);
  expect(await requests(page)).toEqual([]);

  await page.locator('#draft').fill('Read the time from the dial.');
  await button(page, 'Send message').click();
  await expect(page.locator('.turn:not(.pending-turn)')).toHaveCount(2);
  await page.getByRole('button', { name: /^Usage\./ }).click();
  const narration = page.locator('.round').filter({ has: page.getByText(/^Round \d+ · narration/) });
  if (await narration.getAttribute('open') === null) await narration.locator('summary').first().click();
  const bodyDetails = narration.locator('details').filter({ has: page.getByText('Body as sent', { exact: true }) });
  await bodyDetails.locator('summary').click();
  const inspected = JSON.parse((await bodyDetails.locator('pre').textContent())!) as ChatBody;
  expect(inspected.messages).toEqual((await requests(page))[0]!.messages);
  expect(inspected.messages.filter((m) => m.role === 'assistant')).toEqual([{ role: 'assistant', content: openings[0]!.narration }]);
  for (const hidden of [...openings.map((o) => o.title), 'Tin tiles shift', openings[2]!.narration]) expect(JSON.stringify(inspected)).not.toContain(hidden);
  await button(page, 'Close Request inspector').click();

  await undo(page); // Back to the chosen opening.
  await page.request.post(`${PROVIDER}/__test/reset`);
  await button(page, 'More actions for turn 1').click();
  await button(page, 'Retry').click();
  await expect(turn.locator('.swipe-n')).toHaveText('4/4');
  await expect(turn.locator('.turn-metrics')).toBeVisible();
  await expectSaved(page);
  const retried = await stored();
  expect(retried.turns[0]!.swipes).toHaveLength(4);
  expect(retried.turns[0]!.source).toBe('api');
  const retry = (await requests(page))[0]!;
  expect(retry.messages.filter((m) => m.role === 'assistant')).toEqual([]);
  expect(retry.messages.at(-1)?.content).toContain(openingPrompt);
  for (const hidden of ['Three knocks', 'Tin tiles shift', 'waxed paper']) expect(JSON.stringify(retry)).not.toContain(hidden);
  await button(page, 'Previous alternative').click();
  await expect(label(2)).toBeVisible();
  await undo(page);
  await expect(cards).toHaveCount(3);
  await expectSaved(page);
  expect((await stored()).turns).toEqual([]);
  await page.request.post(`${PROVIDER}/__test/reset`);
  await button(page, 'Generate an opening instead').click();
  await expect(turn.locator('.turn-metrics')).toBeVisible();
  await expect(turn.locator('.swipe-n')).toHaveCount(0);
  expect((await requests(page))[0]!.messages).toEqual(retry.messages);
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test('a 20-opening chooser starts at the top and the final authored card can be reached without generation', async ({ page }, info) => {
    const choices = Array.from({ length: 20 }, (_, i) => ({ title: `Drawer ${i + 1}`, narration: `Drawer ${i + 1} contains a slip of blue paper.` }));
    await openSynthetic(page, 'The map cabinet', choices);
    const cards = chooser(page).getByRole('button');
    await expect(cards).toHaveCount(20);
    await expect(cards.first()).toBeInViewport();
    await expect(cards.last()).not.toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('phone-chooser.png'), animations: 'disabled' });
    await cards.last().scrollIntoViewIfNeeded();
    await expect(cards.last()).toBeInViewport();
    await cards.last().tap();
    await expect(page.getByText('Authored opening · Drawer 20', { exact: true })).toBeVisible();
    await expect(page.locator('.swipe-n')).toHaveText('20/20');
    await expect(page.locator('.prose')).toHaveText(choices[19]!.narration);
    expect(await requests(page)).toEqual([]);
  });
});
