import { test, expect } from '@playwright/test';
import { setup, openSettings, closeSettings, selectModel, signIn } from './support.ts';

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
    await page.getByRole('region', { name: 'Model provider selection' }).getByRole('button', { name: /^Auto ·/ }).click();
    await expect(page.getByRole('button', { name: /synthetic-cheap.*Browse models/ })).toBeVisible();

    // media model returns to Visuals
    await page.getByRole('tab', { name: 'Visuals', exact: true }).click();
    await page.getByRole('button', { name: /Choose the media picker model/ }).click();
    await selectModel(page, 'synthetic-visual');
    await expect(page.getByRole('button', { name: /Choose the media picker model/ })).toBeVisible();
    await closeSettings(page);
  });
}

test('model first, then a priced Flex route: reviewing and cancelling never change the active connection', async ({ page }) => {
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('sillynexus.settings.v1') ?? '{}'));
  let lookups = 0;
  await page.route('**/api/models', r => r.fulfill({ json: { ok: true, catalog: {
    models: [{ id: 'unlisted/lamp', name: 'Lamp', ownedBy: null, capabilities: {}, providers: [], inputPerM: 0.16, outputPerM: 0.48,
      cacheReadPerM: null, contextLength: 8000, maxOutputTokens: null, subscriptionIncluded: null }],
    priceUnit: 'USD per 1M tokens', fetchedAt: '2026-12-01T00:00:00Z', source: 'fixture', basic: false,
  } } }));
  await page.route('**/api/model-providers', r => {
    lookups++;
    return r.fulfill({ json: { ok: true, discovery: { supportsProviderSelection: true,
      auto: { prices: { input: null, output: null, cacheRead: null }, tps: null, ttftMs: null, cacheReadRate: null },
      providers: [{ id: 'deepinfra/fp8/flex', name: 'DeepInfra', serviceTier: 'flex', prices: { input: 0.112, output: 0.336, cacheRead: 0.00336 },
        quantization: 'fp8', tps: 135, ttftMs: 1130, uptimePct: 100, privacy: { classification: null, retainsPrompts: null, training: null },
        region: null, maxInputTokens: null, maxOutputTokens: null, cacheReadRate: null, supportsPromptCaching: null, reasoningEfforts: null }],
    } } });
  });
  await signIn(page);
  await page.getByRole('navigation', { name: 'Workspace', exact: true }).getByRole('button', { name: 'Models', exact: true }).click();
  const before = await saved();
  await page.getByRole('combobox', { name: 'Catalogue', exact: true }).selectOption('https://openrouter.ai/api/v1');
  const card = page.getByRole('article', { name: 'Lamp' });
  await expect(card).toBeVisible();
  await expect.poll(() => card.locator('img').evaluate(i => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  expect(lookups).toBe(0);
  await card.getByRole('button', { name: /^Use / }).click();
  await expect(page.getByRole('button', { name: /^DeepInfra/ })).toContainText('135 tok/s');
  await page.getByRole('button', { name: 'Refresh route data' }).click();
  await expect.poll(() => lookups).toBeGreaterThan(1);
  await page.getByRole('button', { name: /Back to models/ }).click();
  expect(await saved()).toEqual(before);
  await selectModel(page, 'unlisted/lamp', /^DeepInfra/);
  expect(await saved()).toEqual(before);
  await page.getByRole('button', { name: 'Switch connection and apply' }).click();
  await expect.poll(saved).toMatchObject({ model: 'unlisted/lamp', provider: { id: 'deepinfra/fp8/flex', serviceTier: 'flex' } });
});

test('model browser hides older subversion bloat by default and reveals all versions via toggle', async ({ page }) => {
  const mk = (id: string, name: string) => ({
    id, name, ownedBy: 'deepseek', capabilities: { reasoning: true }, providers: ['deepinfra'],
    inputPerM: 0.25, outputPerM: 0.75, cacheReadPerM: 0.03, contextLength: 128000, maxOutputTokens: 8192, subscriptionIncluded: null,
  });
  await page.route('**/api/models', (r) => r.fulfill({ json: { ok: true, catalog: {
    models: [
      mk('deepseek/deepseek-v4.1-flash-0115', 'DeepSeek V4.1 Flash (0115)'),
      mk('deepseek/deepseek-v4.1-flash-preview', 'DeepSeek V4.1 Flash Preview'),
      mk('deepseek/deepseek-v4.1-flash-latest', 'DeepSeek V4.1 Flash Latest'),
      mk('deepseek/deepseek-v4.1-pro-0115', 'DeepSeek V4.1 Pro (0115)'),
      mk('deepseek/deepseek-v4.1-pro-latest', 'DeepSeek V4.1 Pro Latest'),
      mk('deepseek/deepseek-v3.1', 'DeepSeek V3.1'),
      mk('deepseek/deepseek-v3.2', 'DeepSeek V3.2'),
    ],
    priceUnit: 'USD per 1M tokens', fetchedAt: '2026-12-01T00:00:00Z', source: 'fixture', basic: false,
  } } }));
  await signIn(page);
  await page.getByRole('navigation', { name: 'Workspace', exact: true }).getByRole('button', { name: 'Models', exact: true }).click();
  const list = page.getByRole('list', { name: 'Models', exact: true });
  await expect(list.getByRole('article')).toHaveCount(3);
  await expect(list.getByRole('article', { name: 'DeepSeek V4.1 Flash Latest' })).toBeVisible();
  await expect(list.getByRole('article', { name: 'DeepSeek V4.1 Pro Latest' })).toBeVisible();
  await expect(list.getByRole('article', { name: 'DeepSeek V3.2' })).toBeVisible();

  const toggle = page.getByRole('button', { name: 'Show all versions (+4)', exact: true });
  await expect(toggle).toBeVisible();
  const box = await toggle.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  await toggle.click();
  await expect(list.getByRole('article')).toHaveCount(7);
  await page.getByRole('button', { name: 'Hide older versions', exact: true }).click();
  await expect(list.getByRole('article')).toHaveCount(3);
});
