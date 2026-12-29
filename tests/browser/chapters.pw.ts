import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { DEFAULT_PROMPTS, DEFAULT_SETTINGS } from '../../src/core/defaults.ts';
import type { ChatBody } from '../../src/core/types.ts';
import { setup, reloadAndUnlock, connect, finishReply, playTurns, requests, PROVIDER } from './support.ts';

const fixture = (page: Page, action: string, data?: string) => page.request.post(`${PROVIDER}/__test/${action}`, data ? { data } : undefined);
const isSummary = (r: ChatBody) => !!r.messages[0]?.content?.includes('Turns to summarize:');
const isNarration = (r: ChatBody) => r.messages[0]?.role === 'system' && r.messages[0].content?.startsWith(DEFAULT_PROMPTS.system.trim());
const summaryCalls = async (page: Page) => (await requests(page)).filter(isSummary);
const narrationCalls = async (page: Page) => (await requests(page)).filter(isNarration);
const lastNarration = async (page: Page) => (await narrationCalls(page)).at(-1)!;
/** Turn numbers of every "Scene N" input inside a text. */
const scenes = (text: string) => [...text.matchAll(/\bScene (\d+)\b/g)].map((m) => Number(m[1]));

async function openMemory(page: Page) {
  await page.getByRole('button', { name: 'Quick commands', exact: true }).click();
  await page.getByRole('button', { name: 'Chapters and memory', exact: true }).click();
  await expect(page.getByLabel('Turns per chapter')).toBeVisible();
}
async function closePanel(page: Page) {
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('Turns per chapter')).toHaveCount(0);
}
/** A new story writes its chapters by itself. These scenarios package them by hand. */
async function configure(page: Page, opts: { high?: boolean }) {
  await openMemory(page);
  await page.getByRole('switch', { name: /^Chapter summaries/ }).uncheck();
  await page.getByLabel('Turns per chapter').fill('5');
  await page.getByLabel('Turns per chapter').blur();
  await expect(page.getByLabel('Turns per chapter')).toHaveValue('5');
  await expect(page.getByRole('checkbox', { name: /automatically/i })).toHaveCount(0);
  if (opts.high) await page.getByRole('radio', { name: /High compression/ }).check();
  await closePanel(page);
}
/** Plays the story up to `total` turns: turn 1 is the opening, turn k ≥ 2 has the input "Scene k". */
async function playTo(page: Page, total: number, after?: (turns: number) => Promise<void>) {
  await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
  await finishReply(page);
  await after?.(1);
  if (!after) return playTurns(page, Array.from({ length: total - 1 }, (_, i) => `Scene ${i + 2}`));
  for (let k = 2; k <= total; k++) {
    await send(page, `Scene ${k}`);
    await after(k);
  }
}
async function send(page: Page, text: string) {
  await expect(page.locator('#draft')).toBeEditable();
  await page.locator('#draft').fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await finishReply(page);
}
async function spendRow(page: Page, expected: string) {
  await page.locator('.reader .meter').click();
  const row = page.getByRole('region', { name: 'Spending' }).locator('tr', { hasText: 'Chapter summaries' });
  await expect(row.locator('td')).toHaveText(expected);
  await page.keyboard.press('Escape');
}
/** Each summary request may only contain its own block, and only turns outside the 20 most recent. */
function expectOnlyBlock(body: ChatBody, from: number, to: number, turnsAtSend: number) {
  const text = body.messages[0]!.content as string;
  expect(text).toContain(`turns ${from}–${to}`);
  const found = scenes(text.slice(text.indexOf('Turns to summarize:')));
  expect(found.length).toBeGreaterThan(0);
  for (const n of found) {
    expect(n).toBeGreaterThanOrEqual(from);
    expect(n).toBeLessThanOrEqual(to);
    expect(n).toBeLessThanOrEqual(turnsAtSend - 20);
  }
}
/** Scrolls the reader so the chapter marker above the first shown turn is visible. */
async function toTop(page: Page) {
  await page.locator('.narrative').hover();
  for (let i = 0; i < 40 && !(await page.locator('.chapter-marker').evaluate((e) => e.getBoundingClientRect().top >= 0)); i++) await page.mouse.wheel(0, -2000);
}
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test.describe(`chapters (${name})`, () => {
    test.beforeEach(async ({ page }) => {
      test.setTimeout(300_000);
      await page.setViewportSize(viewport);
      // These scenarios exercise chapter transactions, not the per-word reveal animation.
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await fixture(page, 'reset');
    });

    test(`defaults, no summary traffic once manual, manual compression (${name})`, async ({ page }, testInfo) => {
      await setup(page, `chapters-pause-${name}`);
      await openMemory(page);
      await expect(page.getByRole('switch', { name: 'Chapter summaries: Automatic', exact: true })).toBeChecked();
      await expect(page.getByLabel('Turns per chapter')).toHaveValue('20');
      await expect(page.getByRole('radio', { name: /Balanced/ })).toBeChecked();
      await expect(page.getByRole('checkbox', { name: /automatically/i })).toHaveCount(0);
      // The mock provider is not NanoGPT, so the NanoGPT summary default falls back to the narrator model.
      await expect(page.getByText(DEFAULT_SETTINGS.model).first()).toBeVisible();
      await expect(page.getByText('Nothing to package yet.')).toBeVisible();
      expect(await noOverflow(page)).toBe(true);
      if (viewport.width < 600) {
        const h = await page.getByRole('button', { name: 'Package now' }).evaluate((e) => e.getBoundingClientRect().height);
        expect(h).toBeGreaterThanOrEqual(44);
      }
      await page.screenshot({ path: testInfo.outputPath(`${name}-memory-empty.png`), animations: 'disabled' });
      // Typing is not clamped per keystroke; blur clamps.
      const size = page.getByLabel('Turns per chapter');
      await size.selectText();
      await size.pressSequentially('30');
      await size.blur();
      await expect(size).toHaveValue('30');
      await expect(page.getByRole('radio', { name: /Balanced/ })).toHaveAccessibleName(/Up to 1[.,\s]?050 words \(35 words\/turn\)/);
      await size.selectText();
      await size.pressSequentially('3');
      await size.blur();
      await expect(size).toHaveValue('5');
      await expect(page.getByRole('radio', { name: /Balanced/ })).toHaveAccessibleName(/Up to 175 words \(35 words\/turn\)/);
      await size.fill('');
      await size.blur();
      await expect(size).toHaveValue('5');
      await closePanel(page);
      await configure(page, {});

      await fixture(page, 'summary-mode', 'ok');
      await playTo(page, 25);
      await send(page, 'Scene 26');
      expect((await summaryCalls(page)).length).toBe(0);
      expect('tools' in (await lastNarration(page))).toBe(false);
      await reloadAndUnlock(page, `Rain at the observatory chapters-pause-${name}`);
      expect((await summaryCalls(page)).length).toBe(0);
      await connect(page);

      await openMemory(page);
      await page.getByRole('button', { name: /Package .*now/ }).first().click();
      await expect(page.locator('details.chapter').first()).toBeVisible();
      const last = (await summaryCalls(page)).at(-1)!;
      expect(last.model).toBe(DEFAULT_SETTINGS.model);
      expect('tools' in last).toBe(false);
      expect((await summaryCalls(page)).length).toBe(1);
    });

    test(`manual batch of four at High compression, one prefix change (${name})`, async ({ page }, testInfo) => {
      await setup(page, `chapters-batch-${name}`);
      await configure(page, { high: true });
      await playTo(page, 40);
      expect((await summaryCalls(page)).length).toBe(0);
      const before = (await lastNarration(page)).messages[0]!.content;

      const notice = page.locator('.chapter-marker');
      await expect(notice).toHaveText('4 chapters are ready to package — open Memory');
      await toTop(page);
      await expect(notice).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath(`${name}-reader-notice.png`), animations: 'disabled' });

      await fixture(page, 'summary-gate');
      await notice.click();
      await page.getByRole('button', { name: 'Package 4 chapters now', exact: true }).click();
      await expect.poll(async () => (await summaryCalls(page)).length).toBe(1);
      await fixture(page, 'summary-step');
      await expect.poll(async () => (await summaryCalls(page)).length).toBe(2);
      await expect(page.getByRole('status').filter({ hasText: 'Packaging chapter 2 of 4' })).toBeVisible();
      expect(await noOverflow(page)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`${name}-memory-running.png`), animations: 'disabled' });
      await closePanel(page);

      // A turn sent mid-run still sees the old system message: nothing is frozen until the run ends.
      await send(page, 'Scene 41');
      expect((await lastNarration(page)).messages[0]!.content).toBe(before);

      await fixture(page, 'summary-release');
      await expect(page.getByText('4 chapters packaged · turns 1–20 · $0.0004')).toBeVisible();
      const calls = await summaryCalls(page);
      expect(calls).toHaveLength(4);
      calls.forEach((c, i) => {
        const text = c.messages[0]!.content as string;
        expect(text).toContain('into a short event record');
        expect(text).toContain('Treat 75 words as a firm limit');
        const memory = text.split('\n\nTurns to summarize:')[0]!;
        expect(memory).toContain('Memory so far (may be empty):\n');
        if (i === 0) expect(memory).toContain('Memory so far (may be empty):\n(none)');
        expect([...memory.matchAll(/SYNTHETIC CHAPTER SUMMARY #(\d+):/g)].map((m) => Number(m[1])))
          .toEqual(Array.from({ length: i }, (_, j) => j + 1));
        expectOnlyBlock(c, i * 5 + 1, i * 5 + 5, 40);
      });

      await send(page, 'Scene 42');
      await send(page, 'Scene 43');
      const narr = await narrationCalls(page);
      const systems = narr.map((r) => r.messages[0]!.content);
      for (let k = 1; k <= 4; k++) expect(systems.at(-2)).toContain(`SYNTHETIC CHAPTER SUMMARY #${k}:`);
      expect(systems.filter((s, i) => i > 0 && s !== systems[i - 1]).length).toBe(1);
      const history = narr.at(-2)!.messages.slice(1).filter((m) => m.role === 'user').map((m) => String(m.content));
      expect(scenes(history[0]!)).toEqual([21]);

      await openMemory(page);
      await expect(page.locator('details.chapter')).toHaveCount(4);
      const heading = page.getByRole('heading', { name: 'Story memory', exact: true });
      await expect(heading).toBeVisible();
      await heading.scrollIntoViewIfNeeded();
      expect(await noOverflow(page)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`${name}-memory-chapters.png`), animations: 'disabled' });
      await closePanel(page);
      await spendRow(page, '$0.0004 · 4 requests');
    });

    test(`failure at block 3 keeps 1–2 frozen and 3–4 pending (${name})`, async ({ page }, testInfo) => {
      await setup(page, `chapters-fail3-${name}`);
      await configure(page, {});
      await playTo(page, 40);
      await fixture(page, 'summary-mode', 'fail@3');
      await page.locator('.chapter-marker').click();
      await page.getByRole('button', { name: 'Package 4 chapters now', exact: true }).click();
      await expect(page.getByRole('alert').filter({ hasText: 'The summary for turns 11–15 failed' })).toBeVisible();
      await expect(page.locator('details.chapter')).toHaveCount(2);
      await expect(page.getByRole('button', { name: 'Package 2 chapters now', exact: true })).toBeEnabled();
      expect(await summaryCalls(page)).toHaveLength(3);
      await page.screenshot({ path: testInfo.outputPath(`${name}-memory-failed.png`), animations: 'disabled' });
      await closePanel(page);
      const retry = page.getByRole('button', { name: 'Manual summary failed — open Memory to retry' });
      await retry.click();
      await expect(page.getByRole('button', { name: 'Package 2 chapters now', exact: true })).toBeEnabled();
      await expect(page.locator('details.chapter')).toHaveCount(2);
      await closePanel(page);
      await spendRow(page, '≥ $0.0002 · 3 requests, 1 without cost');
    });
  });
}
