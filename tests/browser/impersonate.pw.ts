import { expect, test, type Page } from '@playwright/test';
import type { Story } from '../../src/core/types.ts';
import { connect, expectSaved, finishReply, PROVIDER, requests, signIn, uniqueMarker } from './support.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const turn = (page: Page, index: number) => page.getByRole('article', { name: `Turn ${index}`, exact: true });
const fixture = async (page: Page, action: 'reset' | 'gate' | 'release' | 'fail-next') =>
  expect((await page.request.post(`${PROVIDER}/__test/${action}`)).ok()).toBe(true);
const queueReply = async (page: Page, text: string) =>
  expect((await page.request.post(`${PROVIDER}/__test/say`, { data: text })).ok()).toBe(true);

async function trial(page: Page, opening = '') {
  const title = uniqueMarker('IMPERSONATE');
  await signIn(page);
  await connect(page);
  await fixture(page, 'reset');
  await page.getByTestId('lab-title').fill(title);
  await page.getByTestId('lab-premise').fill('You arrive at a lantern-lit tidal observatory where Rowan awaits.');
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
  return { read };
}

test.use({ reducedMotion: 'reduce' });

test('Impersonate menu generates 3 options, lets the user pick, regenerate, or dismiss without sending a turn', async ({ page }) => {
  test.slow();
  const opening = 'The tide bell tolls once across the causeway. Rowan looks up from the brass charts.';
  const initialDraft = 'Keep this private draft if I dismiss.';
  const { read } = await trial(page, opening);

  const impBtn = button(page, 'Impersonate');
  const menu = page.locator('#impersonate-menu');
  const draft = page.locator('#draft');

  await expect(impBtn).toBeEnabled();
  await draft.fill(initialDraft);

  // 1. Dismissing the menu ("none of the 3") leaves the draft and story completely untouched.
  await queueReply(page, [
    '<option label="Direct">"I brought the tide tables," I say, setting the leather satchel beside the charts.</option>',
    '<option label="Cautious">I pause at the archway and study Rowan\'s expression before speaking.</option>',
    '<option label="Playful">I tap the brass bell twice. "Did I miss the first watch?"</option>',
  ].join('\n'));
  await impBtn.click();
  await expect(menu).toBeVisible();
  await expect(menu.locator('.impersonate-option')).toHaveCount(3);
  await expect(menu.getByText('Direct', { exact: true })).toBeVisible();
  await expect(menu.getByText('Cautious', { exact: true })).toBeVisible();
  await expect(menu.getByText('Playful', { exact: true })).toBeVisible();
  // Story must NOT have gained a turn.
  expect((await read()).story.turns).toHaveLength(1);
  await expect(draft).toHaveValue(initialDraft);

  // Close with Escape: draft stays intact.
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(draft).toHaveValue(initialDraft);

  // 2. Provider error shows inline retry inside the mini menu; Regenerate loads 3 fresh options.
  await fixture(page, 'fail-next');
  await impBtn.click();
  await expect(menu.locator('[role=alert]')).toBeVisible();
  await expect(draft).toHaveValue(initialDraft);

  await queueReply(page, [
    '<option label="Urgent">"The harbor gate is already flooding," I warn Rowan.</option>',
    '<option label="Quiet">I unroll the wet map without a word and point to the northern reef.</option>',
    '<option label="Skeptical">"Who sent the signal flare ten minutes ago?" I ask.</option>',
  ].join('\n'));
  await menu.getByRole('button', { name: 'Generate 3 new options', exact: true }).click();
  await expect(menu.locator('.impersonate-option')).toHaveCount(3);

  // 3. Picking option 2 fills the composer box for editing without auto-sending.
  await menu.locator('.impersonate-option').nth(1).click();
  await expect(menu).toHaveCount(0);
  await expect(draft).toHaveValue('I unroll the wet map without a word and point to the northern reef.');
  expect((await read()).story.turns).toHaveLength(1);

  // User edits the chosen suggestion and submits it as a normal turn.
  await draft.fill('I unroll the wet map without a word and point to the northern reef. "Look at the depths."');
  await button(page, 'Send message').click();
  await finishReply(page);
  await expectSaved(page);

  const after = (await read()).story;
  expect(after.turns).toHaveLength(2);
  expect(after.turns[1]).toMatchObject({
    kind: 'action',
    input: 'I unroll the wet map without a word and point to the northern reef. "Look at the depths."',
  });
  await expect(turn(page, 2)).toBeVisible();

  // Verify Impersonate uses its compact dedicated prompt while the normal story turn keeps its own narrator system prompt.
  const wire = await requests(page);
  expect(wire.length).toBeGreaterThanOrEqual(4);
  expect(wire[0]!.messages[0]?.content).toContain('protagonist dialogue and action coach');
  expect(wire[0]!.messages[0]?.content).not.toEqual(wire.at(-1)!.messages[0]?.content);
});

test('Impersonate stays disabled before the story opens and cancels cleanly mid-flight', async ({ page }) => {
  await trial(page);
  await expect(button(page, 'Impersonate')).toBeDisabled();
  await button(page, 'Begin the story').click();
  await finishReply(page);
  await expectSaved(page);
  await expect(button(page, 'Impersonate')).toBeEnabled();

  await fixture(page, 'gate');
  try {
    await button(page, 'Impersonate').click();
    await expect(page.locator('#impersonate-menu')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel impersonate', exact: true }).click();
    await expect(page.locator('#impersonate-menu')).toHaveCount(0);
  } finally {
    await fixture(page, 'release');
  }
});

test('Impersonate menu stays inside a phone viewport, closes on outside click, and shows in Request inspector', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await trial(page, 'Lanterns sway over the wet stones as Rowan lowers her spyglass.');

  await queueReply(page, [
    '<option label="Direct">"What did you spot out on the reef?" I ask, stepping closer.</option>',
    '<option label="Cautious">I glance back down the stairs before joining Rowan at the rail.</option>',
    '<option label="Bold">I take the spyglass gently from her hand and aim it at the horizon.</option>',
  ].join('\n'));
  await button(page, 'Impersonate').click();
  const menu = page.locator('#impersonate-menu');
  await expect(menu).toBeVisible();
  await expect(menu.locator('.impersonate-option')).toHaveCount(3);

  const box = await menu.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  expect(box!.y + box!.height).toBeLessThanOrEqual(844);

  // Clicking outside on the reading column dismisses the settled menu cleanly.
  await page.locator('.reader-title').click();
  await expect(menu).toHaveCount(0);

  // Request inspector records the last Impersonate exchange.
  await page.getByRole('button', { name: 'Quick commands', exact: true }).click();
  await button(page, 'Inspect request').click();
  await expect(page.getByRole('heading', { name: 'Last exchange · Impersonate', exact: true })).toBeVisible();
});
