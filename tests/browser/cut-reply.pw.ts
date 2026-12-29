import { expect, test, type Page } from '@playwright/test';
import { ledgerTotal } from '../../src/core/spend.ts';
import { createLabStory, finishReply, openSettings, PROVIDER, requests, start, turnTexts, uniqueMarker } from './support.ts';

const START = 'You push the observatory door open with your shoulder, catch';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const cut = (page: Page) => page.locator('.unfinished-reply');
const fixture = async (page: Page, action: 'gate' | 'gate-each' | 'step' | 'release' | 'fail-next' | 'reset') =>
  expect((await page.request.post(`${PROVIDER}/__test/${action}`)).ok()).toBe(true);

test.use({ reducedMotion: 'reduce' });

test('a stopped or cut reply can be kept or discarded: a new turn, an extension and a retry', async ({ page }) => {
  // Counts the locks that keep a phone from going to sleep.
  await page.addInitScript(() => {
    const awake = { now: 0 };
    Object.assign(window, { awake });
    Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => {
      awake.now++;
      const lock = { released: false, release: async () => { if (!lock.released) awake.now--; lock.released = true; } };
      return lock;
    } } });
  });
  const awake = () => page.evaluate(() => (window as unknown as { awake: { now: number } }).awake.now);
  await start(page);
  await fixture(page, 'reset');
  const read = await createLabStory(page, uniqueMarker('CUT'), 'The bell rings.');
  const last = page.locator('.turn').last();

  // Stopped by the player: nothing is saved until they say so, and Discard leaves the story alone.
  await page.locator('#draft').fill('I open the door.');
  await fixture(page, 'gate');
  try {
    await button(page, 'Send message').click();
    await expect(page.locator('.pending-turn .prose')).toContainText('You push');
    await expect.poll(awake).toBe(1);
    await button(page, 'Stop request').click();
    await expect(cut(page).locator('.prose')).toHaveText(START);
  } finally { await fixture(page, 'release'); }
  await expect.poll(awake).toBe(0);
  await cut(page).getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(cut(page)).toHaveCount(0);
  await expect(page.locator('#draft')).toHaveValue('I open the door.');
  expect((await read()).turns).toHaveLength(1);

  // A new turn whose connection fails half way. The provider was already paid, so keeping it adds no spending.
  await fixture(page, 'fail-next');
  await button(page, 'Send message').click();
  await expect(cut(page).locator('.prose')).toHaveText(START);
  const problem = page.locator('.director [role=alert]');
  await expect(problem).toContainText('Keep what arrived, or discard it.');
  await expect(problem).not.toContainText('not saved');
  const paid = ledgerTotal((await read()).spend);
  await button(page, 'Keep what arrived').click();
  await expect(cut(page)).toHaveCount(0);
  await expect(problem).toHaveCount(0);
  await expect(page.locator('#draft')).toHaveValue('');
  await expect(last.locator('.you')).toHaveText('I open the door.');
  await expect(last.locator('.prose')).toHaveText(START);
  const kept = await read();
  expect(kept.turns.map((t) => t.narration)).toEqual(['The bell rings.', START]);
  expect(kept.turns[1]!.rounds.at(-1)!.finishReason).toBe('interrupted');
  expect(ledgerTotal(kept.spend)).toEqual(paid);

  // Extend goes on from there. When that is cut too, only its end is new.
  await fixture(page, 'fail-next');
  await last.getByRole('button', { name: 'Extend', exact: true }).click();
  await expect(cut(page).locator('.prose')).toHaveText(START);
  await button(page, 'Keep what arrived').click();
  await expect(last.locator('.prose')).toContainText(new RegExp(`${START}\\s+${START}`));

  // A retry becomes another version and the first one stays.
  await fixture(page, 'fail-next');
  await button(page, 'Retry last reply').click();
  await button(page, 'Keep what arrived').click();
  await expect(last.getByLabel('Alternative 2 of 2')).toBeVisible();
  const retried = await read();
  expect(retried.turns).toHaveLength(2);
  expect(retried.turns[1]!.swipes!.map((s) => s.narration.split('You push').length - 1)).toEqual([2, 1]);
  expect((await requests(page)).filter((r) => r.stream)).toHaveLength(4);

  // Editing the last input takes the turn away too, so it offers the same way back as Undo.
  await openSettings(page);
  await page.getByRole('tab', { name: 'History', exact: true }).click();
  await button(page, 'Edit last input').click();
  await expect(page.locator('.turn')).toHaveCount(1);
  await expect(page.locator('#draft')).toHaveValue('I open the door.');
  await button(page, 'Put it back').click();
  await expect(last.getByLabel('Alternative 2 of 2')).toBeVisible();
});

test('sending while Impersonate is thinking stops it and loses nothing', async ({ page }) => {
  await start(page);
  await fixture(page, 'reset');
  const read = await createLabStory(page, uniqueMarker('IMPSEND'), 'The bell rings.');
  await fixture(page, 'gate');
  try {
    await button(page, 'Impersonate').click();
    await expect.poll(async () => (await requests(page)).length).toBe(1);
    await page.locator('#draft').fill('I open the door.');
    await button(page, 'Send message').click();
    await expect(page.locator('#impersonate-menu')).toHaveCount(0);
    await expect(page.locator('.pending-turn .prose')).toContainText('You push');
  } finally { await fixture(page, 'release'); }
  await finishReply(page);
  const story = await read();
  expect(story.turns).toHaveLength(2);
  expect(await turnTexts(page)).toHaveLength(2);
  await expect(page.locator('.director [role=alert]')).toHaveCount(0);
  // The suggestions that were stopped are in the spending too, without a known price.
  expect(ledgerTotal(story.spend)).toMatchObject({ requests: 2, unknown: 1 });
});

test('the turns already on the page are not drawn again for each piece of a reply', async ({ page }) => {
  // React tells its developer tools about each update. A turn it touched has another fiber, with flag 1 if it was drawn again.
  await page.addInitScript(() => {
    interface Fiber { tag: number; flags: number; memoizedProps: { turn?: { id: string }; actions?: unknown } | null; child: Fiber | null; sibling: Fiber | null }
    const drawn: Record<string, number> = {}, last = new Map<string, Fiber>();
    const visit = (fiber: Fiber | null) => {
      for (let f = fiber; f; f = f.sibling) {
        const id = f.memoizedProps?.actions && (f.tag === 0 || f.tag === 15) ? f.memoizedProps.turn?.id : undefined;
        if (id) {
          if (last.get(id) !== f && f.flags & 1) drawn[id] = (drawn[id] ?? 0) + 1;
          last.set(id, f);
        } else visit(f.child);
      }
    };
    Object.assign(window, { drawn, __REACT_DEVTOOLS_GLOBAL_HOOK__: { supportsFiber: true, inject: () => 1, onCommitFiberUnmount: () => {}, onCommitFiberRoot: (_id: number, root: { current: Fiber }) => visit(root.current) } });
  });
  const drawn = () => page.evaluate(() => ({ ...(window as unknown as { drawn: Record<string, number> }).drawn }));
  await start(page);
  await fixture(page, 'reset');
  const read = await createLabStory(page, uniqueMarker('DRAWN'), 'The bell rings.');
  await button(page, 'Continue').click();
  await finishReply(page);
  const past = (await read()).turns.map((t) => t.id);
  const prose = page.locator('.pending-turn .prose');
  await fixture(page, 'gate-each');
  try {
    await button(page, 'Continue').click();
    await expect(prose).toContainText('You push');
    const before = await drawn();
    for (let i = 0; i < 5; i++) {
      const length = (await prose.innerText()).length;
      await fixture(page, 'step');
      await expect.poll(async () => (await prose.innerText()).length).toBeGreaterThan(length);
    }
    const after = await drawn();
    const writing = Object.keys(after).find((id) => !past.includes(id))!;
    expect(after[writing]! - before[writing]!).toBeGreaterThanOrEqual(5);
    expect(past.map((id) => after[id]! - before[id]!)).toEqual(past.map(() => 0));
  } finally { await fixture(page, 'release'); }
  await finishReply(page);
});
