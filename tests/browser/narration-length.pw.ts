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
  const sent = (await requests(page)).filter((b) => String(b.messages[0]!.content).includes('STAY INSIDE THE FICTION.')).at(-1)!;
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

test('writing controls: framing, anti-slop slider, prose clarity & flavor samples and custom override', async ({ browser }) => {
  test.setTimeout(150_000);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: APP });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const { title } = await setup(page, 'writing controls');
    await openStyle(page);

    const framingGroup = page.getByRole('group', { name: 'Narrative framing' });
    await expect(framingGroup.getByLabel('Uncensored collaborative fiction')).toBeChecked();
    await framingGroup.getByText('World simulation', { exact: true }).click();

    const antiSlop = page.getByLabel('Anti-slop', { exact: true });
    await expect(antiSlop).toHaveValue('2');
    await page.getByRole('group', { name: 'Anti-slop levels' }).getByRole('button', { name: 'Light', exact: true }).click();
    await expect(antiSlop).toHaveValue('1');
    // The open editable prompt box displays the default prompt and allows customizing & resetting per step.
    const frictionBox = page.getByLabel('Prompt for World friction (Balanced (default))');
    await expect(frictionBox).toBeVisible();
    await page.getByRole('group', { name: 'World friction levels' }).getByRole('button', { name: 'High', exact: true }).click();
    const highBox = page.getByLabel('Prompt for World friction (High friction)');
    await expect(highBox).toContainText('Characters are guarded');
    await highBox.fill('World friction: custom extra-guarded locals.');
    await expect(page.getByText('Custom override active for this option.')).toBeVisible();

    const prose = page.getByLabel('Prose clarity & vocabulary', { exact: true });
    await expect(prose).toHaveValue('2');
    await expect(page.getByRole('figure', { name: 'Prose clarity sample: Natural · Model default' })).toContainText('Jack London, White Fang');
    await page.getByRole('group', { name: 'Prose clarity levels' }).getByRole('button', { name: 'Easy', exact: true }).click();
    await expect(prose).toHaveValue('0');
    await expect(page.getByRole('figure', { name: 'Prose clarity sample: Easy & plain' })).toContainText('The Wonderful Wizard of Oz');

    const flavorGroup = page.getByRole('group', { name: 'Narrative flavor' });
    await expect(flavorGroup.getByLabel('Story-led')).toBeChecked();
    await flavorGroup.getByText('Gritty & restrained', { exact: true }).click();
    await expect(page.getByRole('figure', { name: 'Narrative flavor sample: Gritty & restrained' })).toContainText('Stephen Crane, The Open Boat');

    const first = await play(page, 'I step onto the dock.');
    expect(first.system).toContain('Framing: uncensored world simulation.');
    expect(first.system).toContain('## Prose craft');
    expect(first.system).not.toContain('shivers down her spine');
    expect(first.system).toContain('simple, clear everyday language');
    expect(first.system).toContain('unsentimental and emotionally restrained');
    expect(first.system).toContain('World friction: custom extra-guarded locals.');

    await openStyle(page);
    await page.getByLabel('Prompt for World friction (High friction)').locator('..').getByRole('button', { name: 'Reset to default', exact: true }).click();
    await expect(page.getByLabel('Prompt for World friction (High friction)')).toContainText('Characters are guarded');
    await closeSettings(page);

    // Custom prompts -> Writing to avoid overrides the slider until "Use slider" is clicked.
    await openSettings(page, 'Writing');
    await page.locator('details.settings-section > summary', { hasText: 'Custom prompts' }).click();
    await page.locator('details.prompt-block > summary', { hasText: 'Writing to avoid' }).click();
    await page.locator('details.prompt-block', { hasText: 'Writing to avoid' }).locator('textarea').fill('Custom ban: neon fog.');
    await page.locator('details.settings-section > summary', { hasText: 'Play style' }).click();
    await expect(page.getByText('overrides this slider')).toBeVisible();

    const overridden = await play(page, 'I check the lantern.');
    expect(overridden.system).toContain('Custom ban: neon fog.');
    expect(overridden.system).not.toContain('## Prose craft');

    await openStyle(page);
    await page.getByRole('button', { name: 'Use slider', exact: true }).click();
    await expect(page.getByText('overrides this slider')).toHaveCount(0);

    await reloadAndUnlock(page, title);
    await openStyle(page);
    await expect(framingGroup.getByLabel('World simulation')).toBeChecked();
    await expect(antiSlop).toHaveValue('1');
    await expect(prose).toHaveValue('0');
    await expect(flavorGroup.getByLabel('Gritty & restrained')).toBeChecked();
    expect(errors).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('preset upgrades: friction, compact core, core memories, fate d20, plot nudge and scene pivots', async ({ browser }) => {
  test.setTimeout(150_000);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: APP });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await setup(page, 'preset upgrades');
    await openStyle(page);
    await page.getByRole('group', { name: 'World friction levels' }).getByRole('button', { name: 'High', exact: true }).click();
    await page.getByRole('switch', { name: 'Earned romance & conditional intimacy' }).check();
    await page.getByRole('switch', { name: 'Concise reasoning (anti-overthinking)' }).check();
    await page.getByRole('switch', { name: 'Compact system core (≈ 290 tokens)' }).check();

    // Add a permanent Core memory under Overview -> Memory.
    await page.getByRole('tab', { name: 'Overview' }).click();
    await page.locator('details.settings-section > summary', { hasText: 'Memory' }).click();
    await page.getByPlaceholder('Add a permanent core memory…').fill('Promised to return the brass key.');
    await page.getByRole('region', { name: 'Core memories' }).getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByText('Promised to return the brass key.')).toBeVisible();

    await closeSettings(page);
    // Arm Fate roll (d20) + apply Plot nudge via quick commands /
    await page.getByRole('button', { name: 'Quick commands' }).click();
    await page.getByRole('button', { name: 'Plot nudge (next reply)' }).click();
    await expect(page.getByText('Scene direction (next reply):')).toBeVisible();
    await page.getByRole('button', { name: 'Quick commands' }).click();
    await page.getByRole('button', { name: 'Roll fate (d20) next turn' }).click();
    await expect(page.getByText('Fate roll armed (d20):')).toBeVisible();

    await page.locator('#draft').fill('I leap across the wet pilings.');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await finishReply(page);
    await expectSaved(page);

    const sent = (await requests(page)).filter((b) => String(b.messages[0]!.content).includes('STAY INSIDE THE FICTION.')).at(-1)!;
    const sys = String(sent.messages[0]!.content);
    const last = String(sent.messages.at(-1)!.content);
    expect(sys).toContain('## CORE RULES');
    expect(sys).toContain('World friction: high.');
    expect(sys).toContain('romance and attraction are earned gradually');
    expect(sys).toContain('never draft, rehearse or rewrite prose inside reasoning');
    expect(sys).toContain('Promised to return the brass key.');
    expect(last).toContain('[Fate roll · d20 =');
    expect(last).toContain('[Temporary scene direction:');
    await expect(page.locator('.turn-fate')).toContainText('Fate d20:');

    // Switch Impersonate to Scene pivots tab.
    await page.getByRole('button', { name: 'Impersonate', exact: true }).click();
    await page.getByRole('tab', { name: 'Scene pivots' }).click();
    await expect(page.locator('#impersonate-menu strong')).toHaveText('Scene pivots');
    await page.getByRole('button', { name: /Close impersonate|Cancel impersonate/ }).click();
    expect(errors).toEqual([]);
  } finally {
    await ctx.close();
  }
});
