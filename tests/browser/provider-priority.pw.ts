import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ProviderOption } from '../../src/core/providers.ts';
import { SETTINGS_KEY } from '../../src/core/storage.ts';
import { APP, openSettings, signIn, uniqueMarker } from './support.ts';

const MODEL = 'deepseek/test-model';
const OPENROUTER = 'https://openrouter.ai/api/v1';
const precision = ['DeepSeek', 'Atlas', 'North', 'Vale', 'Orbit'];
const noOfficial = ['Atlas', 'North', 'Vale', 'DeepSeek', 'Orbit'];
const picker = (page: Page, role: string) => page.getByRole('region', { name: `${role} provider`, exact: true });
const rows = (region: Locator) => region.getByRole('list').getByRole('button');
const expectOrder = (region: Locator, names: string[]) => expect(rows(region)).toHaveText(names.map(name => new RegExp(`^${name}`)));
const savedTag = (page: Page) => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '{}').provider?.id ?? null, SETTINGS_KEY);

function option(id: string, name: string, quantization: string | null, output: number, tps: number, ttftMs: number): ProviderOption {
  return {
    id, name, quantization, prices: { input: null, output, cacheRead: null }, tps, ttftMs,
    privacy: { classification: null, retainsPrompts: null, training: null }, region: null, uptimePct: null,
    available: null, cacheReadRate: null, supportsPromptCaching: null, maxInputTokens: null, maxOutputTokens: null,
    reasoningEfforts: null, tokenizer: null,
  };
}

async function openDefaults(page: Page, router = false) {
  const unexpected: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== APP || url.pathname === '/api/generate') {
      unexpected.push(`${url.origin}${url.pathname}`);
      return route.abort();
    }
    if (url.pathname === '/api/model-providers') {
      const { model, baseUrl } = route.request().postDataJSON();
      const providers = [
        option('vale', 'Vale', 'mxfp4', 1, 20, 900),
        option(model === MODEL ? 'deepseek' : 'independent-host', 'DeepSeek', null, 12, 1, 4000),
        option(baseUrl === OPENROUTER ? 'north/zone-2/fp8' : 'north-fp8', 'North', 'fp8', 4, 90, 600),
        option('orbit', 'Orbit', null, 2, 70, 100),
        option('atlas', 'Atlas', 'fp16', 3, 50, 300),
      ];
      return route.fulfill({ json: { ok: true, discovery: {
        supportsProviderSelection: true,
        auto: { prices: { input: null, output: null, cacheRead: null }, tps: null, ttftMs: null, cacheReadRate: null },
        providers: baseUrl === OPENROUTER ? providers.map(p => ({ ...p, tps: null })) : providers,
      } } });
    }
    if (['/api/models', '/api/balance', '/api/openrouter-balance'].includes(url.pathname)) {
      return route.fulfill({ json: { ok: false, code: 'unreachable', message: 'Not used by this synthetic test.' } });
    }
    return route.continue();
  });
  await signIn(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  if (router) await page.getByLabel(/^Endpoint URL/).fill(OPENROUTER);
  await page.getByLabel(/^Model ID/).fill(MODEL);
  return unexpected;
}

test.use({ serviceWorkers: 'block' });

for (const viewport of [{ width: 1440, height: 900 }, { width: 360, height: 800 }]) {
  test.describe(`${viewport.width}px`, () => {
    const phone = viewport.width === 360;
    test.use({ viewport, hasTouch: phone, isMobile: phone });

    test('provider sort changes list order, not the chosen route', async ({ page }, info) => {
      const unexpected = await openDefaults(page);
      const region = picker(page, 'Default');
      const card = region.locator('.pp-card');
      const auto = region.locator('.pp-auto');
      const sort = region.getByRole('combobox', { name: 'Sort by' });
      await card.press('Enter');
      await expect(sort).toHaveValue('precision');
      await expect(sort).toHaveAccessibleDescription(/official routes.*reported bit depth.*not by response quality/i);
      await expectOrder(region, precision);
      await expect(rows(region).first().getByText('Official', { exact: true })).toBeVisible();
      await expect(rows(region).first()).toContainText('Precision unknown');
      await expect(rows(region).last()).toContainText('Precision unknown');
      await expect(auto).toHaveAttribute('aria-pressed', 'true');
      await expect(rows(region).and(page.getByRole('button', { pressed: true }))).toHaveCount(0);
      expect(await savedTag(page)).toBeNull();

      await page.keyboard.press('Tab');
      await expect(auto).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(sort).toBeFocused();
      await auto.evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
      expect(await page.evaluate(() => [innerWidth, document.documentElement.scrollWidth])).toEqual([viewport.width, viewport.width]);
      expect(await region.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`provider-priority-${viewport.width}.png`), animations: 'disabled' });

      await sort.press('ArrowDown');
      await expect(sort).toHaveValue('price');
      await expectOrder(region, ['DeepSeek', 'Vale', 'Orbit', 'Atlas', 'North']);
      expect(await savedTag(page)).toBeNull();
      await sort.press('Tab');
      await expect(rows(region).first()).toBeFocused();
      await rows(region).last().press('Enter');
      await expect(card).toContainText('North · fixed');
      await expect.poll(() => savedTag(page)).toBe('north-fp8');
      await card.press('Enter');
      for (const [value, names] of [
        ['speed', ['DeepSeek', 'North', 'Orbit', 'Atlas', 'Vale']],
        ['ttft', ['DeepSeek', 'Orbit', 'Atlas', 'North', 'Vale']],
        ['precision', precision],
        ['price', ['DeepSeek', 'Vale', 'Orbit', 'Atlas', 'North']],
      ] as const) {
        await sort.selectOption(value);
        await expectOrder(region, [...names]);
        await expect(region.getByRole('list').getByRole('button', { pressed: true })).toHaveAccessibleName(/^North/);
        expect(await savedTag(page)).toBe('north-fp8');
      }
      if (phone) await auto.tap();
      else await auto.press('Space');
      await expect(card).toContainText('Auto · NanoGPT chooses');
      await expect.poll(() => savedTag(page)).toBeNull();
      expect(unexpected).toEqual([]);
    });
  });
}

test('story roles share the ordering without changing inherited or exact endpoint tags', async ({ page }) => {
  const unexpected = await openDefaults(page, true);
  const defaults = picker(page, 'Default');
  await defaults.locator('.pp-card').click();
  await rows(defaults).getByText(/^FP8$/i).click();
  await expect.poll(() => savedTag(page)).toBe('north/zone-2/fp8');
  await page.getByRole('button', { name: '‹ Back to Library', exact: true }).click();

  const title = uniqueMarker('ProviderPriority');
  await page.getByTestId('lab-title').fill(title);
  await page.getByTestId('lab-premise').fill('Synthetic provider menu test.');
  await page.getByTestId('lab-create').click();
  await expect(page.locator('.reader-title')).toHaveText(title);
  await openSettings(page);
  const narrator = picker(page, 'Narration');
  await expect(narrator.locator('.pp-card')).toContainText('North · fixed · From Settings');
  await narrator.locator('.pp-card').click();
  await expect(narrator.getByRole('combobox')).toHaveValue('precision');
  await expectOrder(narrator, precision);
  await narrator.getByRole('combobox').selectOption('price');
  await expect(narrator.getByRole('list').getByRole('button', { pressed: true })).toHaveAccessibleName(/^North/);
  await narrator.locator('.pp-auto').click();
  await expect(narrator.locator('.pp-card')).toContainText('Auto for this story');
  await narrator.getByRole('button', { name: 'Use Settings default' }).click();
  await expect(narrator.locator('.pp-card')).toContainText('From Settings');

  for (const role of ['Media picker', 'Summary']) {
    await page.getByRole('tab', { name: role === 'Summary' ? 'Overview' : 'Visuals', exact: true }).click();
    if (role === 'Summary') await page.locator('summary').filter({ hasText: /^Memory/ }).click();
    const region = picker(page, role);
    await region.locator('.pp-card').click();
    await expect(region.getByRole('combobox')).toHaveValue('precision');
    // On OpenRouter the unconfigured media picker uses the narration model; summaries have their own model.
    const usesNarrator = role === 'Media picker';
    if (usesNarrator) await expect(page.getByRole('button', { name: /Choose the media picker model/ })).toContainText(MODEL);
    await expectOrder(region, usesNarrator ? precision : noOfficial);
    await expect(region.getByText('Official', { exact: true })).toHaveCount(usesNarrator ? 1 : 0);
  }
  expect(await savedTag(page)).toBe('north/zone-2/fp8');
  expect(unexpected).toEqual([]);
});
