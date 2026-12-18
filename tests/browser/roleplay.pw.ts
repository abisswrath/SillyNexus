import { test, expect } from '@playwright/test';
import { setup, openSettings, closeSettings, finishReveal, reloadAndUnlock, requests, selectModel, APP, PROVIDER } from './support.ts';

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['mobile', { width: 390, height: 844 }],
] as const) {
  test(`${name}: RP, media, reference composer and persistence`, async ({ browser }, testInfo) => {
    test.slow(); // Multi-turn encrypted saves, screenshots and traced context teardown share this deadline.
    const context = await browser.newContext({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', baseURL: APP });
    const page = await context.newPage();
    const errors: string[] = [];
    const destinations = new Set<string>();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (r) => { if (r.url().startsWith('http')) destinations.add(new URL(r.url()).hostname); });
    try {
      const { title } = await setup(page, `roleplay ${name} ${testInfo.repeatEachIndex}`);
      await openSettings(page, 'Writing');
      const prompts = page.getByText('Custom prompts', { exact: true });
      await prompts.click();
      await page.getByRole('button', { name: 'Use full writing modes', exact: true }).click();
      await expect(page.getByRole('textbox', { name: /^Storyteller prompt/ })).toHaveValue(/^1\. WRITING MODES EXPLAINED/);
      await page.getByRole('button', { name: 'Use compact writing modes', exact: true }).click();
      await expect(page.getByRole('textbox', { name: /^Storyteller prompt/ })).toHaveValue(/^## Writing modes/);
      await prompts.click();
      const range = name === 'mobile' ? '1–2' : '6–8';
      // Narration length lives in the story's Play style section (Fine-tune is open there).
      await page.getByText('Play style', { exact: true }).click();
      const length = page.getByRole('group', { name: 'Narration length (paragraphs)' });
      await expect(length.getByRole('radio', { name: /3–5/ })).toBeChecked();
      await length.getByRole('radio', { name: new RegExp(range) }).check();
      await page.getByText('Play style', { exact: true }).click();
      await page.getByRole('tab', { name: 'Overview', exact: true }).click();
      await page.getByRole('button', { name: /Browse models, prices/ }).click();
      const list = page.getByRole('list', { name: 'Models', exact: true });
      await expect(list.getByRole('article')).toHaveCount(4);
      await page.getByRole('button', { name: /^Filters/ }).click();
      await page.getByRole('combobox', { name: 'Sort', exact: true }).selectOption({ label: 'Input price, low to high' });
      await expect(list.getByRole('article').first()).toContainText('synthetic-visual');
      await expect(list.getByRole('article').last()).toContainText('synthetic-unknown');
      await page.getByRole('button', { name: 'Tools', exact: true }).click();
      await expect(list.getByRole('article')).toHaveCount(2);
      await page.getByRole('button', { name: 'Tools', exact: true }).click();
      await expect.poll(() => page.getByRole('button', { name: 'Tools', exact: true }).evaluate((button) => {
        const style = getComputedStyle(button);
        const luminance = (color: string) => {
          const parts = color.match(/[\d.]+/g);
          if (!parts) throw new Error('Unrecognized computed colour');
          const channels = parts.slice(0, 3).map((n) => Number(n) / 255).map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
          return .2126 * channels[0]! + .7152 * channels[1]! + .0722 * channels[2]!;
        };
        const a = luminance(style.color);
        const b = luminance(style.backgroundColor);
        return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      })).toBeGreaterThanOrEqual(4.5);
      expect((await page.locator('.mp-quick .mp-chip').first().boundingBox())!.height).toBeGreaterThanOrEqual(34);
      await page.getByRole('button', { name: 'Done', exact: true }).click();
      expect((await page.locator('.mp-results').boundingBox())!.height).toBeGreaterThan(240);
      expect(await page.locator('.mp-results').evaluate((element) => getComputedStyle(element).overflowY)).toBe('visible');
      await page.screenshot({ path: testInfo.outputPath(`${name}-models.png`), animations: 'disabled' });
      await page.getByRole('searchbox', { name: 'Search models', exact: true }).fill('synthetic-cheap');
      await expect(list.getByRole('article')).toHaveCount(1);
      await page.getByRole('searchbox', { name: 'Search models', exact: true }).press('ArrowDown');
      await page.getByRole('searchbox', { name: 'Search models', exact: true }).press('Enter');
      await page.getByRole('region', { name: 'Model provider selection' }).getByRole('button', { name: /^Auto ·/ }).click();
      await expect(page.getByRole('button', { name: /synthetic-cheap.*Browse models/ })).toBeVisible();
      await page.getByRole('tab', { name: 'Visuals', exact: true }).click();
      await page.getByRole('button', { name: /Choose the media picker model/ }).click();
      await selectModel(page, 'synthetic-visual');
      await closeSettings(page);

      await page.request.post(`${PROVIDER}/__test/reset`);
      await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Show full reply', exact: true })).toBeVisible();
      const firstLength = (await page.locator('.prose').last().innerText()).length;
      await expect.poll(async () => (await page.locator('.prose').last().innerText()).length).toBeGreaterThan(firstLength);
      await finishReveal(page);
      const plain = await requests(page);
      expect(plain).toHaveLength(2);
      expect(plain.map((b) => b.model)).toEqual(['synthetic-cheap', 'synthetic-visual']);
      expect(plain.every((b) => !('tools' in b) && !('tool_choice' in b))).toBe(true);
      expect(plain[0]!.messages[0]!.content).toMatch(/^OBJECTIVE AND PERSONA\n[\s\S]*\n\n## Writing modes/);
      expect(plain[0]!.messages[0]!.content).toContain(`Narration length: write ${range} paragraphs`);
      expect(plain[0]!.messages.at(-1)?.content).toContain(`${range} short prose paragraphs for this passage; stop by paragraph ${name === 'mobile' ? 2 : 8}`);
      expect(plain[0]!.messages[0]!.content).toContain("an arrival can reveal a job offer, but accepting it is the user's call");
      expect(plain[0]!.messages[0]!.content).toContain('Follow an implicit exit');
      expect(JSON.stringify(plain[1])).not.toContain('short prose paragraphs for this passage');
      expect(plain[1]!.messages).toHaveLength(2);
      expect(plain[1]!.messages[1]!.content).toContain('You push the observatory door open');
      expect(JSON.stringify(plain)).not.toContain('synthetic-browser-key');
      await expect(page.locator('.standin')).toHaveCount(1);
      const layout = await page.evaluate(() => ({
        height: innerHeight,
        narration: document.querySelector('.narrative')!.clientHeight,
        composer: document.querySelector('.director')!.clientHeight,
        overflow: document.documentElement.scrollWidth > innerWidth,
        header: document.querySelector('.reader-bar')!.getBoundingClientRect().height,
      }));
      expect(layout.narration / layout.height).toBeGreaterThan(0.65);
      expect(layout.composer / layout.height).toBeLessThan(0.22);
      // A narrow phone adds one thin session/total strip under the 44 px controls.
      expect(layout.header).toBeLessThanOrEqual(72);
      expect(layout.overflow).toBe(false);
      await page.screenshot({ path: testInfo.outputPath(`${name}-reader.png`), animations: 'disabled' });

      await openSettings(page);
      const dialog = page.getByRole('dialog', { name: 'Story settings', exact: true });
      const bounds = await dialog.boundingBox();
      expect(bounds!.y).toBeGreaterThanOrEqual(0);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height + 1);
      await page.screenshot({ path: testInfo.outputPath(`${name}-settings.png`), animations: 'disabled' });
      await closeSettings(page);
      await page.request.post(`${PROVIDER}/__test/reset`);
      await page.locator('#draft').fill('Check the clock and let me explain the charts.');
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await page.locator('#draft').fill('My next action, drafted while waiting');
      await finishReveal(page);
      await expect(page.locator('#draft')).toHaveValue('My next action, drafted while waiting');
      await page.locator('#draft').fill('');
      const narrated = await requests(page);
      expect(narrated).toHaveLength(2);
      expect(narrated.every((b) => !('tools' in b) && !('tool_choice' in b))).toBe(true);
      expect(narrated.every((b) => b.messages.every((m) => (m.role as string) !== 'tool' && !('tool_calls' in m)))).toBe(true);
      await page.getByRole('button', { name: /^Usage\./ }).click();
      await expect(page.locator('.round')).toHaveCount(2);
      await expect(page.locator('.round').last()).toContainText('media selection');
      await expect(page.getByRole('dialog')).not.toContainText('synthetic-browser-key');
      await page.getByRole('button', { name: 'Close Request inspector', exact: true }).click();

      await page.getByRole('button', { name: 'Insert quoted dialogue', exact: true }).click();
      await expect(page.locator('#draft')).toHaveValue('""');
      await page.locator('#draft').fill('');
      await page.getByRole('button', { name: 'Expand input', exact: true }).click();
      expect((await page.locator('#draft').boundingBox())!.height).toBeGreaterThan(140);
      await page.getByRole('button', { name: 'Collapse input', exact: true }).click();
      await page.locator('#draft').fill('Make the dialogue warmer.');
      await page.getByRole('button', { name: 'Retry + with your text', exact: true }).click();
      await finishReveal(page);
      await expect(page.locator('#draft')).toHaveValue('');
      await expect(page.locator('[aria-label="Alternative 2 of 2"]')).toBeVisible();

      await openSettings(page);
      await page.getByRole('tab', { name: 'Visuals', exact: true }).click();
      await page.getByRole('switch', { name: 'AI media picker', exact: true }).uncheck();
      await page.getByRole('tab', { name: 'Overview', exact: true }).click();
      await page.getByRole('tab', { name: 'UI / UX', exact: true }).click();
      await page.getByRole('switch', { name: 'Auto-scroll while reading', exact: true }).uncheck();
      await page.getByRole('slider', { name: /^Narration font size/ }).press('End');
      await closeSettings(page);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.request.post(`${PROVIDER}/__test/reset`);
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Stop request', exact: true })).toHaveCount(0);
      await expect.poll(async () => (await requests(page)).length).toBe(1);
      await expect(page.getByRole('button', { name: 'Show full reply', exact: true })).toHaveCount(0);
      const noFunctions = (await requests(page))[0]!;
      expect('tools' in noFunctions).toBe(false);
      expect(noFunctions.messages.some((m) => (m.role as string) === 'tool' || 'tool_calls' in m)).toBe(false);
      await reloadAndUnlock(page, title);
      await expect(page.locator('.reader')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Show full reply', exact: true })).toHaveCount(0);
      await openSettings(page, 'Writing');
      await page.getByText('Play style', { exact: true }).click();
      await expect(length.getByRole('radio', { name: new RegExp(range) })).toBeChecked();
      await page.getByRole('tab', { name: 'UI / UX', exact: true }).click();
      await expect(page.getByRole('switch', { name: 'Auto-scroll while reading', exact: true })).not.toBeChecked();
      await expect(page.getByRole('slider', { name: /^Narration font size/ })).toHaveValue('28');
      await closeSettings(page);
      if (name === 'mobile') {
        await page.setViewportSize({ width: 390, height: 460 });
        await page.locator('#draft').focus();
        const input = (await page.locator('#draft').boundingBox())!;
        expect(input.y + input.height).toBeLessThan(460);
        expect(await page.locator('.narrative').evaluate((e) => e.clientHeight)).toBeGreaterThan(200);
      }
      expect(errors).toEqual([]);
      expect([...destinations]).toEqual(['127.0.0.1']);
      await testInfo.attach('layout measurements', { body: JSON.stringify(layout, null, 2), contentType: 'application/json' });
    } finally { await context.close(); }
  });
}

test('story settings separate writing, systems and logging without losing a draft', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setup(page, 'story areas');
  await page.locator('#draft').fill('Wait by the harbour.');
  const commands = page.getByRole('button', { name: 'Quick commands' });
  await commands.press('Enter');
  await expect(page.getByRole('button', { name: 'Scene direction…' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Plot nudge (next reply)', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(commands).toBeFocused();
  await openSettings(page);
  const area = page.getByRole('tabpanel');
  const tab = (name: string) => page.getByRole('tab', { name, exact: true });
  const close = page.getByRole('button', { name: 'Close Story settings' });
  const memory = area.locator('summary').filter({ hasText: /^Memory/ });
  await expect(memory).toBeVisible();
  await close.press('Shift+Tab');
  await expect(memory).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await expect(area.getByTestId('story-policy')).toHaveCount(0);
  await expect(area.getByText('Telemetry & message logging')).toHaveCount(0);
  await tab('Overview').press('ArrowDown');
  await expect(tab('Writing')).toBeFocused();
  await expect(area.getByText('Play style', { exact: true })).toBeVisible();
  await expect(area.getByTestId('story-policy')).toBeVisible();
  await expect(area.getByTestId('menus-settings')).toHaveCount(0);
  await close.press('Shift+Tab');
  await expect(area.locator('summary').filter({ hasText: 'Chat settings' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await tab('Writing').press('ArrowDown');
  await expect(tab('Systems')).toBeFocused();
  await expect(area.getByTestId('menus-settings')).toBeVisible();
  await expect(area.getByTestId('character-sheets-settings')).toBeVisible();
  await area.getByRole('button', { name: /Toggle packs/ }).click();
  await expect(tab('Packs')).toBeFocused();
  await expect(area.getByTestId('expansion-packs-panel')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await tab('Packs').press('Home');
  await expect(tab('Overview')).toBeInViewport();
  await area.getByRole('button', { name: /Inspect request/ }).click();
  await expect(page.getByRole('slider', { name: 'Story telemetry logging level' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#draft')).toHaveValue('Wait by the harbour.');
});
