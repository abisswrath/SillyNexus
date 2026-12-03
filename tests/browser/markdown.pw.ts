import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { resolve } from 'node:path';
import { APP, PROVIDER, closeSettings, finishReply, openGallery, openSettings, portraitPng, reloadAndUnlock, setup } from './support.ts';

const SHOTS = resolve('test-results', 'sn023-screens');
const RAW = /[<>*~#`]/;
const fixture = (page: Page, action: string) => page.request.post(`${PROVIDER}/__test/${action}`);

/** A protected story with a scene behind the text, the media picker off and the compact size at its default. */
async function stage(page: Page, name: string): Promise<string> {
  const { title } = await setup(page, `${name} system panels`, { opening: 'The System waits for your call.' });
  await openGallery(page);
  const bg = page.locator('section[aria-labelledby="g-bg"]');
  await bg.locator('input[type="file"][multiple]').setInputFiles([{ name: 'Harbor Lights.png', mimeType: 'image/png', buffer: portraitPng(3) }]);
  await bg.getByRole('button', { name: 'Show now', exact: true }).click();
  await page.getByRole('button', { name: /^Close/ }).first().click();
  await openSettings(page);
  await page.getByRole('tab', { name: 'Visuals', exact: true }).click();
  await page.getByRole('switch', { name: 'AI media picker', exact: true }).uncheck();
  await page.getByRole('tab', { name: 'UI / UX' }).click();
  await expect(page.getByLabel(/^Compact replies/)).toHaveValue('85');
  await closeSettings(page);
  return title;
}

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`${name}: system panels and compact <t> replies`, async ({ browser }) => {
    const context = await browser.newContext({ viewport, isMobile: name === 'phone', hasTouch: name === 'phone', baseURL: APP });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await fixture(page, 'reset');
      const title = await stage(page, name);
      // Every frame of the live reply is checked for raw Markdown.
      await page.evaluate((raw) => {
        const w = window as unknown as { __raw: string[] };
        w.__raw = [];
        const re = new RegExp(raw);
        const check = () => document.querySelectorAll('.reader .prose').forEach((el) => {
          const t = el.textContent ?? '';
          if (re.test(t)) w.__raw.push(t.slice(-120));
        });
        new MutationObserver(check).observe(document.querySelector('.reader')!, { subtree: true, childList: true, characterData: true });
      }, RAW.source);

      const turn = page.locator('.turn:not(.pending-turn)').last();
      const ratio = (scope = turn) => scope.evaluate((el) => {
        const px = (sel: string) => parseFloat(getComputedStyle(el.querySelector(sel)!).fontSize);
        return px('.md-compact > p') / px('.prose > p');
      });

      await fixture(page, 'gate');
      await page.locator('#draft').fill('Open my System window');
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      // The first streamed words already read compact; the tag never shows.
      await expect(page.locator('.pending-turn .md-compact .strong')).toHaveText('Dawn · Ashfall Market');
      await fixture(page, 'release');
      const opening = page.locator('.md-panel.md-enter');
      await expect(opening).toHaveCount(1);
      await expect(opening).toHaveCSS('animation-name', 'panel-open');
      await page.screenshot({ path: `${SHOTS}/${name}-revealing.png` });
      await finishReply(page);

      const panel = turn.locator('.md-panel');
      await expect(panel).toHaveCount(1);
      await expect(panel).toHaveAttribute('role', 'group');
      await expect(panel).toHaveAttribute('aria-label', 'You — System Sheet');
      await expect(panel.locator('.md-line')).toHaveCount(6);
      await expect(panel.locator('.md-gap')).toHaveCount(2);
      await expect(panel.locator('.md-title')).toHaveText('You — System Sheet');
      await expect(panel.locator('.md-head')).toHaveText('Changes (this turn)');
      await expect(panel.locator('.md-key')).toHaveText(['Status:', 'Skills:', 'HP:', 'Gold:']);
      await expect(panel.locator('.md-chip')).toHaveText('Ember Lance');
      await expect(panel.locator('.strike')).toHaveText('Spark');
      await expect(panel.locator('.md-item')).toHaveCount(2);
      await expect(turn.locator('.md-compact')).toHaveCount(1);
      await expect(turn.locator('.md-compact h3.md-h2')).toHaveText('What changed');
      await expect(turn.locator('.md-compact ol.md-list > li')).toHaveCount(2);
      await expect(turn.locator('.md-compact .md-rule')).toHaveCount(1);
      await expect(turn.locator('.prose > p')).toHaveText('The market wakes around you, and somewhere a bell begins to ring.');
      await expect(turn.locator('.dialogue')).toHaveText('"Status window,"');
      await expect(page.locator('.md-enter')).toHaveCount(0);
      expect(await turn.locator('.prose').textContent()).not.toMatch(RAW);
      expect(await page.evaluate(() => (window as unknown as { __raw: string[] }).__raw)).toEqual([]);
      expect(await ratio()).toBeCloseTo(0.85, 2);

      await openSettings(page);
      await page.getByRole('tab', { name: 'UI / UX' }).click();
      await page.getByLabel(/^Compact replies/).fill('70');
      await expect(page.getByText('Compact replies (<t>) · 70%', { exact: true })).toBeVisible();
      await closeSettings(page);
      expect(await ratio()).toBeCloseTo(0.7, 2);
      await panel.screenshot({ path: `${SHOTS}/${name}-panel.png`, animations: 'disabled' });
      await page.screenshot({ path: `${SHOTS}/${name}-settled.png`, animations: 'disabled' });

      await page.locator('#draft').fill('Look around the market.');
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await finishReply(page);
      // The stored and sent narration keeps the model's own format.
      const history = (await (await page.request.get(`${PROVIDER}/__test/requests`)).json() as Array<{ messages: Array<{ role: string; content: string }> }>).at(-1)!.messages;
      expect(history.some((m) => m.role === 'assistant' && m.content.startsWith('<t>**Dawn') && m.content.includes('\n> ### You — System Sheet'))).toBe(true);

      await reloadAndUnlock(page, title);
      const saved = page.locator('.turn').nth(1);
      await expect(saved.locator('.md-panel .md-line')).toHaveCount(6);
      await expect(page.locator('.md-enter, .word-enter')).toHaveCount(0);
      expect(await ratio(saved)).toBeCloseTo(0.7, 2);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(await page.locator('.narrative').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await fixture(page, 'release');
      await context.close();
    }
  });
}
