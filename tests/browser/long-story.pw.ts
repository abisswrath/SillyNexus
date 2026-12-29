import { test, expect } from '@playwright/test';
import { authoredOpening } from '../../src/core/factory.ts';
import type { Story, Turn } from '../../src/core/types.ts';
import { createSampleStory } from '../fixtures.ts';
import { APP, signIn, storyCard, uniqueMarker } from './support.ts';

const LINE = 'The road goes on past the mill. ';

for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]] as const) {
  test(`a long story opens at its end, and reading back never moves the text (${name})`, async ({ browser }) => {
    const context = await browser.newContext({ viewport, isMobile: name === 'phone', hasTouch: name === 'phone', baseURL: APP });
    const page = await context.newPage();
    try {
      await signIn(page);
      const base = createSampleStory(), title = `Long road ${uniqueMarker('LONG')}`;
      // From two lines to several screens each, so no guess at a turn's height is right.
      const turns = Array.from({ length: 150 }, (_, i): Turn => ({
        ...authoredOpening(Array.from({ length: 1 + (i * 5) % 9 }, (_, k) => LINE.repeat(1 + (i * 3 + k) % 9)).join('\n\n')),
        kind: 'action', input: `Step ${i + 1}`, source: 'api', rounds: [{ usage: null, finishReason: 'stop', purpose: 'narration', model: 'synthetic' }],
      }));
      const story: Story = { ...base, title, updatedAt: Date.now(), turns: [...base.turns, ...turns] };
      expect((await page.request.put(`${APP}/api/plain-stories/${story.id}`, { headers: { origin: APP }, data: { story } })).ok()).toBe(true);
      await page.reload();
      const open = storyCard(page, title).getByRole('button', { name: 'Open', exact: true });
      await expect(open).toBeVisible();
      const away = page.evaluate(() => new Promise<number>((resolve) => {
        let frames = 0, still = 0;
        const look = () => {
          const el = document.querySelector('.narrative');
          if (el?.querySelector('.turn')) {
            if (el.scrollHeight - el.clientHeight - el.scrollTop > el.clientHeight) { frames++; still = 0; } else still++;
          }
          if (still < 30) requestAnimationFrame(look); else resolve(frames);
        };
        look();
      }));
      await open.click();
      // Running through the whole story took dozens of frames.
      expect(await away).toBeLessThan(4);

      await page.locator('.narrative').hover();
      await page.mouse.wheel(0, -200);
      const moved = await page.locator('.narrative').evaluate(async (el) => {
        const frame = () => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); });
        await new Promise((resolve) => { setTimeout(resolve, 400); });
        let worst = 0;
        for (let i = 0; i < 120 && el.scrollTop > 1000; i++) {
          const box = el.getBoundingClientRect();
          const line = [0.3, 0.45, 0.6, 0.75].map((k) => document.elementFromPoint(box.left + box.width / 2, box.top + box.height * k)?.closest('.turn p')).find(Boolean);
          const before = line?.getBoundingClientRect().top ?? 0;
          el.scrollTop -= 300;
          await frame();
          if (line) worst = Math.max(worst, Math.abs(line.getBoundingClientRect().top - before - 300));
        }
        return worst;
      });
      expect(moved).toBeLessThan(3);

      // Something a turn opens over the page is not held inside the turn.
      const metrics = page.locator('.turn:not(.latest) .turn-metrics').first();
      await metrics.locator('summary').click();
      await metrics.getByRole('button', { name: 'Usage details', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Usage details', exact: true });
      await expect(dialog).toBeInViewport({ ratio: 1 });
      expect(await page.locator('.usage-modal-scrim').boundingBox()).toEqual({ x: 0, y: 0, ...viewport });
      await dialog.getByRole('button', { name: 'Close usage details', exact: true }).click();
      await expect(dialog).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
}
