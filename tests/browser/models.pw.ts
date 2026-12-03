import { test, expect } from '@playwright/test';
import { setup, openSettings, closeSettings, selectModel } from './support.ts';

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
  ['landscape', { width: 740, height: 360 }],
] as const) {
  test(`model browser layout and flows (${name})`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await setup(page, `models-${name}`);
    await openSettings(page);
    await page.getByRole('button', { name: /Browse models, prices/ }).click();
    const list = page.getByRole('list', { name: 'Models', exact: true });
    await expect(list.getByRole('article')).toHaveCount(4);

    const metrics = await page.evaluate(() => {
      const card = document.querySelector('.mp-card')!.getBoundingClientRect();
      const results = document.querySelector('.mp-results')!;
      const small = Array.from(document.querySelectorAll<HTMLElement>('.mp button, .mp input:not([type=checkbox]), .mp select, .mp summary'))
        .filter((el) => el.offsetParent !== null)
        .map((el) => ({ n: (el.getAttribute('aria-label') ?? el.textContent ?? el.className).slice(0, 30), h: el.getBoundingClientRect().height }))
        .filter((x) => x.h < 44);
      return {
        cardTopRatio: card.top / innerHeight, cardWidthRatio: card.width / innerWidth,
        resultsOverflowY: getComputedStyle(results).overflowY,
        activeTag: document.activeElement?.tagName, activeIsInput: document.activeElement?.matches('input, textarea') ?? false,
        pageOverflow: document.documentElement.scrollWidth - innerWidth, small,
      };
    });
    console.log(name, JSON.stringify(metrics));
    expect(metrics.resultsOverflowY).toBe('visible');
    expect(metrics.activeIsInput).toBe(false);
    expect(metrics.pageOverflow).toBeLessThanOrEqual(0);
    expect(metrics.small).toEqual([]);
    if (name === 'phone') {
      expect(metrics.cardTopRatio).toBeLessThan(0.35);
      expect(metrics.cardWidthRatio).toBeGreaterThan(0.9);
    }
    await expect(list.getByRole('article').first()).toContainText(/per|\$|\/ 1M/);
    await page.screenshot({ path: testInfo.outputPath(`${name}-models.png`), animations: 'disabled' });

    // search, favourite, custom ID
    const search = page.getByRole('searchbox', { name: 'Search models', exact: true });
    await search.fill('synthetic-cheap');
    await expect(list.getByRole('article')).toHaveCount(1);
    await list.getByRole('button', { name: /^Favorite / }).click();
    await expect(list.getByRole('button', { name: /^Favorite / })).toHaveAttribute('aria-pressed', 'true');
    await search.fill('');
    await page.getByRole('button', { name: 'Favorites', exact: true }).click();
    await expect(list.getByRole('article')).toHaveCount(1);
    await page.getByRole('button', { name: 'All models', exact: true }).click();
    await page.getByRole('button', { name: 'Custom ID', exact: true }).click();
    await expect(page.getByPlaceholder('provider/model-name')).toBeVisible();

    // keyboard selection returns to settings
    await search.fill('synthetic-cheap');
    await search.press('ArrowDown');
    await search.press('Enter');
    await expect(page.getByRole('button', { name: /synthetic-cheap.*Browse models/ })).toBeVisible();

    // media model returns to Visuals
    await page.getByRole('tab', { name: 'Visuals', exact: true }).click();
    await page.getByRole('button', { name: /Choose the media picker model/ }).click();
    await selectModel(page, 'synthetic-visual');
    await expect(page.getByRole('button', { name: /Choose the media picker model/ })).toBeVisible();
    await closeSettings(page);
  });
}
