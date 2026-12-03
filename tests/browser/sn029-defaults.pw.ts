import { test, expect, type Page } from '@playwright/test';
import { signIn, createStory, openSettings, closeSettings, selectModel } from './support.ts';

const SHOTS = process.env.SN_SHOT_DIR ?? '';
const prices = { input: 0.4, output: 1.2, cacheRead: 0.04 };
const option = (id: string, name: string) => ({
  id, name, available: true, prices, quantization: null, tps: 45.7, ttftMs: 800, cacheReadRate: 0.5, supportsPromptCaching: true,
  maxInputTokens: 128000, maxOutputTokens: 8000, reasoningEfforts: null,
  privacy: { classification: null, retainsPrompts: false, training: false }, region: { code: 'US', label: 'United States' },
  uptimePct: 99.2, tokenizer: null,
});
const DISCOVERY = {
  ok: true,
  discovery: {
    supportsProviderSelection: true,
    auto: { prices, tps: 120, ttftMs: 500, cacheReadRate: 0.4 },
    providers: [option('astorias', 'Astorias'), option('beta-fp4', 'Beta fp4')],
  },
};
const CAPS = { reasoning: null, toolCalling: null, vision: null, videoInput: null, audioInput: null, structuredOutput: null, pdfUpload: null, parallelToolCalls: null, batchApi: null };
const CATALOG = {
  ok: true,
  catalog: {
    models: ['z-ai/glm-5.3-flash-uncensored', 'mock-other'].map((id) => ({
      id, name: `Mock ${id}`, ownedBy: null, description: 'Synthetic fixture.', contextLength: 32000, maxOutputTokens: 4000,
      inputPerM: 0.5, outputPerM: 1.5, cacheReadPerM: null, tieredPricing: false, capabilities: CAPS, inputModalities: null,
      outputModalities: null, reasoningEfforts: null, subscriptionIncluded: null, category: null,
    })),
    source: 'synthetic', fetchedAt: '2026-01-01T00:00:00.000Z', priceUnit: 'USD per 1M tokens', basic: false,
  },
};

const noOverflow = async (page: Page) => {
  const bad = await page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const root = document.documentElement;
    const clipped = dialog ? Array.from(dialog.querySelectorAll<HTMLElement>('.pp, .pp-card, .hint, button')).filter((el) => {
      if (el.closest('[role=tablist]')) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1);
    }).map((el) => (el.className || el.tagName) + ':' + (el.textContent || '').slice(0, 30) + ':' + Math.round(el.getBoundingClientRect().right)) : [];
    return { page: root.scrollWidth > window.innerWidth, clipped };
  });
  expect(bad).toEqual({ page: false, clipped: [] });
};

for (const [name, viewport] of [['360', { width: 360, height: 800 }], ['1280', { width: 1280, height: 900 }]] as const) {
  test(`new default model, provider and reasoning in Settings (${name}px)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.route('**/api/model-providers', (route) => route.fulfill({ json: DISCOVERY }));
    await page.route('**/api/models', (route) => route.fulfill({ json: CATALOG }));
    await page.route('**/api/balance', (route) => route.fulfill({ json: { ok: false, code: 'unreachable', message: 'Synthetic: no balance.' } }));
    await signIn(page);
    await createStory(page, { title: `Defaults ${name}` });
    await expect(page.getByRole('button', { name: 'Begin the story', exact: true })).toBeVisible();
    const shot = async (file: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${file}-${name}.png`, animations: 'disabled' }); };

    await openSettings(page);
    await page.getByRole('tab', { name: 'Connection', exact: true }).click();
    await expect(page.getByText(/Default: z-ai\/glm-5\.3-flash-uncensored/)).toBeVisible();
    const defaults = page.getByTestId('settings-defaults');
    await defaults.scrollIntoViewIfNeeded();
    const provider = defaults.getByRole('region', { name: 'Default provider' });
    await expect(provider).toBeVisible();
    await expect(provider.locator('.pp-card')).toContainText('Astorias');
    await expect(defaults.getByRole('heading', { name: 'Narration defaults' })).toBeVisible();
    await expect(defaults.getByText('Default provider')).toHaveCount(1);
    await expect(defaults.locator('select').nth(0)).toHaveValue('on');
    await expect(defaults.locator('select').nth(1)).toHaveValue('low');
    await noOverflow(page);
    await shot('settings');

    // Story settings: an inheriting story follows Settings.
    await page.getByRole('tab', { name: 'Overview', exact: true }).click();
    const narration = page.getByRole('region', { name: 'Narration provider' });
    const card = narration.locator('.pp-card');
    await narration.scrollIntoViewIfNeeded();
    await expect(card).toContainText('From Settings');
    await noOverflow(page);
    await shot('story-settings');
    await card.click();
    await narration.getByRole('button', { name: /^Auto/ }).click();
    await expect(card).toContainText('Auto for this story');
    await expect(card).not.toContainText('From Settings');
    await narration.getByRole('button', { name: 'Use Settings default', exact: true }).click();
    await expect(card).toContainText('From Settings');

    // A story with its own model does not inherit.
    await page.locator('.model-card').first().click();
    await selectModel(page, 'mock-other');
    if (!(await page.getByRole('region', { name: 'Narration provider' }).count())) {
      await openSettings(page);
      await page.getByRole('tab', { name: 'Overview', exact: true }).click();
    }
    const own = page.getByRole('region', { name: 'Narration provider' });
    await expect(own.locator('.pp-card')).not.toContainText('From Settings');
    await expect(own.getByRole('button', { name: 'Use Settings default', exact: true })).toHaveCount(0);    await closeSettings(page);
  });
}
