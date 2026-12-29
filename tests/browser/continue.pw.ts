import { expect, test, type Page } from '@playwright/test';
import type { Story } from '../../src/core/types.ts';
import { APP, closeSettings, connect, expectSaved, finishReply, openSettings, PROVIDER, requests, uniqueMarker, start } from './support.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const turn = (page: Page, index: number) => page.getByRole('article', { name: `Turn ${index}`, exact: true });
const fixture = async (page: Page, action: 'reset' | 'gate' | 'release' | 'fail-next') =>
  expect((await page.request.post(`${PROVIDER}/__test/${action}`)).ok()).toBe(true);

async function trial(page: Page, opening = '') {
  const title = uniqueMarker('NEXTTURN');
  await start(page);
  await fixture(page, 'reset');
  await page.getByTestId('lab-title').fill(title);
  await page.getByTestId('lab-premise').fill('You keep watch at a tidal observatory.');
  await page.getByTestId('lab-opening').fill(opening);
  await page.getByTestId('lab-create').click();
  await expect(page.locator('.reader-title')).toHaveText(title, { timeout: 20_000 });
  const { stories } = await (await page.request.get('/api/lab')).json() as { stories: Array<{ title: string; id: string }> };
  const url = `/api/lab/${stories.find((s) => s.title === title)!.id}`;
  const read = async () => {
    const r = await page.request.get(url);
    expect(r.ok()).toBe(true);
    return await r.json() as { story: Story; updatedAt: number };
  };
  const openFromLibrary = async () => {
    await connect(page);
    await page.getByTestId('lab-card').filter({ hasText: title }).getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.locator('.reader-title')).toHaveText(title);
  };
  return { url, read, openFromLibrary };
}

test.use({ reducedMotion: 'reduce' });

test('Continue starts a fresh turn, preserves a draft, and supports Retry, Extend and Undo', async ({ page }) => {
  test.slow();
  const opening = 'The tide bell rings once. The stairs ahead are dry.';
  const direction = 'Decide what the protagonist does at the next bell and narrate a new passage.';
  const draft = 'A private draft for later: ask who rang the tide bell.';
  const { url, read, openFromLibrary } = await trial(page, opening);
  const advance = button(page, 'Continue'), first = turn(page, 1), second = turn(page, 2);
  await expect(advance).toHaveCount(1);
  await expect(first.getByRole('button', { name: 'Extend', exact: true })).toBeVisible();
  expect(await requests(page)).toEqual([]);

  await openSettings(page, 'Writing');
  await page.getByText('Custom prompts', { exact: true }).click();
  await page.locator('summary').filter({ hasText: /^Continue request$/ }).click();
  await page.getByRole('textbox', { name: /^Continue request/ }).fill(direction);
  await expect(page.locator('summary').filter({ hasText: /^Extend reply request/ })).toBeVisible();
  await closeSettings(page);
  await expectSaved(page);
  const original = (await read()).story.turns[0]!;
  await page.locator('#draft').fill(draft);

  await fixture(page, 'fail-next');
  await advance.click();
  await expect(page.locator('.director [role=alert]')).toBeVisible();
  await expect(second).toHaveCount(0);
  await expect(page.locator('#draft')).toHaveValue(draft);

  await fixture(page, 'gate');
  try {
    await advance.click();
    await expect(second.locator('.prose')).toContainText('You push');
    await expect(first.locator('.prose')).toHaveText(opening);
    await expect(second.locator('.you')).toHaveCount(0);
    await expect(advance).toBeDisabled();
    await button(page, 'Stop request').click();
    await expect(second).toHaveCount(0);
    await expect(page.locator('#draft')).toHaveValue(draft);
  } finally { await fixture(page, 'release'); }

  await advance.dblclick();
  await finishReply(page);
  await expectSaved(page);
  const committed = (await read()).story;
  expect(committed.turns).toHaveLength(2);
  expect(committed.turns[0]).toEqual(original);
  const next = committed.turns[1]!;
  expect(next.id).not.toBe(original.id);
  expect(next).toMatchObject({ kind: 'continue', input: direction });
  await expect(page.locator('#draft')).toHaveValue(draft);
  await expect(second.locator('.you')).toHaveCount(0);
  await expect(first.getByRole('button', { name: 'Extend', exact: true })).toHaveCount(0);
  const wire = await requests(page);
  expect(wire).toHaveLength(3); // failed, stopped, then one committed turn despite the double click
  expect(wire.every((b) => b.messages.at(-1)?.content?.includes(direction))).toBe(true);
  expect(JSON.stringify(wire)).not.toContain(draft);

  await second.getByRole('button', { name: 'More actions for turn 2' }).click();
  await second.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(second.getByRole('textbox', { name: 'Narration', exact: true })).toHaveValue(next.narration);
  await expect(second.getByRole('textbox', { name: 'Your input', exact: true })).toHaveCount(0);
  await second.getByRole('button', { name: 'Cancel', exact: true }).click();
  await fixture(page, 'gate');
  try {
    await second.getByRole('button', { name: /↻ Retry/ }).click();
    await expect(second.locator('.prose')).toContainText('You push');
    await expect(second.locator('.you')).toHaveCount(0);
    await expect(second).not.toContainText(direction);
  } finally { await fixture(page, 'release'); }
  await finishReply(page);
  await expect(second.getByLabel('Alternative 2 of 2')).toBeVisible();
  await page.getByRole('button', { name: /^Usage\./ }).click();
  await expect(page.getByRole('heading', { name: 'Last exchange · Retry', exact: true })).toBeVisible();
  await button(page, 'Close Request inspector').click();
  await expectSaved(page);
  await page.reload();
  await openFromLibrary();
  await expect(second.getByLabel('Alternative 2 of 2')).toBeVisible();
  await expect(second.locator('.you')).toHaveCount(0);
  await page.locator('#draft').fill(draft);
  const retried = (await read()).story.turns[1]!;
  expect(retried).toMatchObject({ id: next.id, kind: 'continue', input: direction });

  await fixture(page, 'gate');
  try {
    await second.getByRole('button', { name: 'Extend', exact: true }).click();
    // The fixture returns the same start every time: old prose plus a new streaming chunk.
    await expect.poll(async () => (await second.locator('.prose').innerText()).split('You push the observatory door open').length - 1).toBe(2);
    await expect(page.getByRole('article')).toHaveCount(2);
  } finally { await fixture(page, 'release'); }
  await finishReply(page);
  await expectSaved(page);
  const extended = (await read()).story.turns;
  expect(extended).toHaveLength(2);
  expect(extended[0]).toEqual(original);
  expect(extended[1]!.id).toBe(next.id);
  expect(extended[1]!.narration).toBe(`${retried.narration}\n\n${retried.narration}`);
  expect(extended[1]!.rounds.length).toBe(retried.rounds.length + 1);
  expect(JSON.stringify(await requests(page))).not.toContain(draft);
  await expect.poll(async () => {
    const log = await (await page.request.get(`${url}/log`)).text();
    return log.trim().split('\n').filter(Boolean).map((line) => (JSON.parse(line) as { event: { type: string; turnId: string; kind: string } }).event)
      .filter((e) => e.type === 'turn-start' && e.turnId === next.id).map((e) => e.kind);
  }).toEqual(['continue', 'retry', 'extend']);

  const undo = async () => {
    await openSettings(page);
    await page.getByRole('tab', { name: 'History', exact: true }).click();
    await button(page, 'Undo last turn').click();
    // The panel closes by itself, so the change is in sight.
    await expect(page.getByRole('dialog', { name: 'Story settings', exact: true })).toHaveCount(0);
    await expect(second).toHaveCount(0);
  };
  await undo();
  await button(page, 'Put it back').click();
  await expect(second).toBeVisible();
  await expectSaved(page);
  expect((await read()).story.turns).toEqual(extended);
  await undo();
  await expect(page.locator('#draft')).toHaveValue(draft);
  await expectSaved(page);
  expect((await read()).story.turns).toEqual([original]);

  // Once the story goes on, the old turn cannot replace what came after it.
  await fixture(page, 'gate');
  try {
    await advance.click();
    await expect(second.locator('.prose')).toContainText('You push');
    await button(page, 'Put it back').click();
    await expect(page.locator('.toast').filter({ hasText: 'The story has changed since then' })).toBeVisible();
  } finally { await fixture(page, 'release'); }
  await finishReply(page);
  await expectSaved(page);
  expect((await read()).story.turns.map((t) => t.narration)).toEqual([original.narration, next.narration]);
});

test('Continue waits for the opening, then works even when Extend is frozen', async ({ page }) => {
  const { url, read, openFromLibrary } = await trial(page);
  await expect(button(page, 'Continue')).toBeDisabled();
  expect(await requests(page)).toEqual([]);
  await button(page, 'Begin the story').click();
  await finishReply(page);
  await expectSaved(page);
  const { story } = await read();
  expect(story.turns).toHaveLength(1);
  await page.reload();
  // Seed the already-frozen boundary in this isolated Lab story, without spending a summary call.
  const chapters = [{ id: 'bell', title: 'The bell', summary: 'You reached the observatory.', fromTurn: 0, toTurn: 1, frozenAt: Date.now() }];
  // The app may save once more after the reload; a write against a stale base is refused, so read again and retry.
  await expect.poll(async () => {
    const latest = await read();
    return (await page.request.put(url, { headers: { Origin: APP }, data: { base: latest.updatedAt, story: { ...latest.story, chapters } } })).ok();
  }, { timeout: 10_000 }).toBe(true);
  await openFromLibrary();
  await expect(button(page, 'Extend')).toBeDisabled();
  await expect(button(page, 'Continue')).toBeEnabled();
  await button(page, 'Continue').click();
  await finishReply(page);
  await expectSaved(page);
  const after = (await read()).story;
  expect(after.turns).toHaveLength(2);
  const opening = story.turns[0]!;
  expect(after.turns[0]).toMatchObject({ id: opening.id, kind: 'opening', source: 'api', narration: opening.narration });
  expect(after.turns[0]!.rounds.length).toBe(opening.rounds.length);
  expect(after.turns[1]!.kind).toBe('continue');
  expect(after.chapters).toEqual(chapters);
});
