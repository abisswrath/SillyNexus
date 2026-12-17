import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { fmtTokens } from '../../src/components/stats.ts';
import { setup, openSettings, closeSettings, finishReply, reloadAndUnlock, requests, selectModel, turnTexts, APP, PROVIDER } from './support.ts';

const fixture = (page: Page, action: string) => page.request.post(`${PROVIDER}/__test/${action}`);
const reasoningMode = (page: Page) => page.locator('.reasoning-settings select').first();
const meterTitle = (page: Page) => page.locator('.reader .meter').getAttribute('title');
const effortValues = (page: Page) => page.getByLabel(/^Reasoning effort/).evaluate((s: HTMLSelectElement) => Array.from(s.options, (o) => o.value));

async function configure(page: Page) {
  await openSettings(page);
  await page.getByRole('button', { name: /Browse models, prices/ }).click();
  await selectModel(page, 'synthetic-large');
  await page.getByRole('tab', { name: 'Writing', exact: true }).click();
  await page.locator('summary').filter({ hasText: /^Chat settings$/ }).click();
  await expect(reasoningMode(page).getByRole('option', { name: 'Off', exact: true })).toBeDisabled();
  await page.getByRole('tab', { name: 'Overview', exact: true }).click();
  await page.getByRole('button', { name: /Browse models, prices/ }).click();
  await selectModel(page, 'synthetic-cheap');
  await page.getByRole('tab', { name: 'Writing', exact: true }).click();
  await page.locator('summary').filter({ hasText: /^Chat settings$/ }).click();
  await reasoningMode(page).selectOption('on');
  await page.getByLabel(/^Reasoning effort/).selectOption('high');
  await page.getByRole('tab', { name: 'Visuals', exact: true }).click();
  await page.getByRole('switch', { name: 'AI media picker', exact: true }).uncheck();
  await closeSettings(page);
}

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['mobile', { width: 390, height: 844 }],
] as const) {
  test(`${name}: live words, reasoning, smooth follow and inline message transactions`, async ({ browser }, testInfo) => {
    // Two streamed turns, a reload and an unlock already take up to ~60 s under load, and closing a traced context adds more.
    test.slow();
    const context = await browser.newContext({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', baseURL: APP });
    // A real frame's timestamp may precede the effect baseline; negative time must never poison the word cursor.
    await context.addInitScript(() => {
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback) => raf((timestamp) => callback(timestamp - 200));
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await fixture(page, 'reset');
      // The story list matches exact titles, so repeats and retries within one server must not reuse one.
      const { title } = await setup(page, `${name} streaming ${testInfo.repeatEachIndex}-${testInfo.retry}`);
      await configure(page);
      await fixture(page, 'gate');
      await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
      await expect(page.locator('.pending-turn .prose')).toContainText('You push');
      await expect(page.getByRole('button', { name: 'Stop request', exact: true })).toBeVisible();
      // A partial stream is never committed: only the preview exists.
      await expect(page.locator('.turn:not(.pending-turn)')).toHaveCount(0);
      const firstWord = await page.locator('.pending-turn .narration-word').first().elementHandle();
      await expect(page.locator('.pending-turn .narration-word').first()).toHaveCSS('animation-name', 'word-arrival');
      await page.locator('.pending-turn .reasoning summary').click();
      await expect(page.locator('.pending-turn .reasoning-body')).toBeVisible();
      const wordsBefore = await page.locator('.pending-turn .narration-word').count();
      await fixture(page, 'release');
      await expect.poll(() => page.locator('.narration-word').count()).toBeGreaterThan(wordsBefore);
      expect(await firstWord!.evaluate((element) => element.isConnected)).toBe(true);
      await finishReply(page);
      const first = (await requests(page))[0]!;
      expect(first.stream).toBe(true);
      expect(first.reasoning_effort).toBe('high');
      expect('tools' in first).toBe(false);
      expect(first.messages[0]!.content).toMatch(/^OBJECTIVE AND PERSONA\n/);
      expect(first.messages[0]!.content).toContain('## Writing modes');
      await expect.poll(() => meterTitle(page)).toContain(`prompt ${fmtTokens(1200)}`);

      await fixture(page, 'gate');
      await page.locator('#draft').fill('Pause for a quieter scene.');
      await page.getByRole('button', { name: 'OOC', exact: true }).click();
      const positions = await page.locator('.narrative').evaluate(async (el) => {
        const samples: number[] = [];
        for (let i = 0; i < 35; i++) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          samples.push(el.scrollTop);
        }
        return samples;
      });
      expect(new Set(positions.map((n) => Math.round(n))).size).toBeGreaterThan(3);
      await expect(page.locator('.pending-turn .prose')).toContainText('You push');
      await page.locator('.narrative').hover();
      await page.mouse.wheel(0, -400);
      await page.waitForTimeout(180);
      const paused = await page.locator('.narrative').evaluate((el) => el.scrollTop);
      await fixture(page, 'release');
      await expect(page.getByRole('button', { name: 'Stop request', exact: true })).toHaveCount(0);
      expect(await page.locator('.narrative').evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(paused + 2);
      await finishReply(page);
      await expect(page.locator('.you').last()).toHaveText('[OOC: Pause for a quieter scene.]');
      expect((await requests(page)).at(-1)!.messages.at(-1)!.content).toContain('[OOC: Pause for a quieter scene.]');

      await page.locator('#draft').fill('Keep this draft');
      page.once('dialog', (dialog) => dialog.dismiss());
      await page.getByRole('button', { name: 'Erase last message', exact: true }).click();
      await expect(page.locator('.turn')).toHaveCount(2);
      page.once('dialog', (dialog) => dialog.accept());
      await page.getByRole('button', { name: 'Erase last message', exact: true }).click();
      await expect(page.locator('.turn')).toHaveCount(2);
      await expect(page.locator('.you').last()).toHaveText('[OOC: Pause for a quieter scene.]');
      await expect(page.locator('.reply-deleted')).toHaveCount(1);
      await expect(page.locator('#draft')).toHaveValue('Keep this draft');
      await page.locator('.turn .prose').first().click();
      const actions = page.getByRole('group', { name: 'Message actions for turn 1' });
      await expect(actions).toBeInViewport({ ratio: 0.99 });
      await page.screenshot({ path: testInfo.outputPath(`${name}-inline-actions.png`), animations: 'disabled' });
      await actions.getByRole('button', { name: 'Edit', exact: true }).click();
      await page.getByRole('textbox', { name: 'Narration', exact: true }).fill('Edited synthetic scene. You read the charts.');
      await page.getByRole('button', { name: 'Save edit', exact: true }).click();
      await expect(page.locator('.turn .prose').first()).toHaveText('Edited synthetic scene. You read the charts.');
      for (const input of ['Next scene', 'Third scene']) {
        await page.locator('#draft').fill(input);
        await page.getByRole('button', { name: 'Send message', exact: true }).click();
        await finishReply(page);
      }
      const before = await turnTexts(page);
      const historical = page.getByRole('article', { name: 'Turn 1', exact: true });
      const retryHere = historical.getByRole('group', { name: 'Message actions for turn 1' }).getByRole('button', { name: 'Retry from here', exact: true });
      await fixture(page, 'fail-next');
      await historical.press('Enter');
      await expect(retryHere).toBeVisible();
      page.once('dialog', (dialog) => dialog.accept());
      await retryHere.press('Enter');
      await finishReply(page);
      expect(await turnTexts(page)).toEqual(before);
      await expect(page.locator('.turn')).toHaveCount(4);
      await historical.press('Enter');
      await expect(retryHere).toBeVisible();
      page.once('dialog', (dialog) => dialog.accept());
      await retryHere.press('Enter');
      await finishReply(page);
      await expect(page.locator('.turn')).toHaveCount(1);

      await fixture(page, 'gate');
      await page.locator('#draft').fill('Stop this synthetic request');
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await expect(page.locator('.pending-turn .prose')).toContainText('You push');
      await page.getByRole('button', { name: 'Stop request', exact: true }).click();
      await expect(page.locator('.pending-turn')).toHaveCount(0);
      await expect(page.locator('.turn')).toHaveCount(1);
      await expect(page.locator('#draft')).toHaveValue('Stop this synthetic request');
      await fixture(page, 'release');
      await openSettings(page, 'Writing');
      await page.locator('summary').filter({ hasText: /^Chat settings$/ }).click();
      await expect(reasoningMode(page)).toHaveValue('on');
      await fixture(page, 'restrict-reasoning');
      await page.getByRole('button', { name: 'Refresh model capabilities', exact: true }).click();
      await expect(page.getByText('The saved effort "high" is no longer advertised. Choose an available level or reset before sending.', { exact: true })).toBeVisible();
      await page.getByLabel(/^Reasoning effort/).selectOption('low');
      expect(await effortValues(page)).toContain('low');
      expect(await effortValues(page)).not.toContain('high');
      await closeSettings(page);
      const persisted = (t: string | null) => (t ?? '').split('\n').filter((l) => !l.startsWith('This session:')).join('\n');
      const usage = persisted(await meterTitle(page));
      // Reloading forgets every key; the encrypted copy must restore the same story.
      await reloadAndUnlock(page, title);
      await expect(page.locator('.turn')).toHaveCount(1);
      await expect(page.getByRole('button', { name: /Show (full reply|available text)/ })).toHaveCount(0);
      expect(persisted(await meterTitle(page))).toBe(usage);
      await openSettings(page, 'Writing');
      await page.locator('summary').filter({ hasText: /^Chat settings$/ }).click();
      await expect(page.getByLabel(/^Reasoning effort/)).toHaveValue('low');
      expect(await effortValues(page)).not.toContain('high');
      await closeSettings(page);
      expect(errors).toEqual([]);
    } finally {
      await fixture(page, 'release');
      await context.close();
    }
  });
}
