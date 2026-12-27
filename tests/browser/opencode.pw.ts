import { test, expect } from '@playwright/test';
import { APP, signIn } from './support.ts';

for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 360, height: 800 }]] as const) {
  test(`${name}: OpenCode Go states its rules before use, shows its limits and lists its models`, async ({ browser }, info) => {
    const context = await browser.newContext({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', reducedMotion: 'reduce', baseURL: APP });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const asked: string[] = [];
    // Nothing here may reach the real service.
    await page.route('**/api/opencode-usage', (r) => r.fulfill({ json: { ok: true, rolling: { percent: 30, limited: false, resetsAt: '2026-12-27T20:00:00Z' }, weekly: { percent: 100, limited: true, resetsAt: '2026-12-28T00:00:00Z' }, monthly: { percent: 55, limited: false, resetsAt: '2027-01-10T00:00:00Z' } } }));
    await page.route('**/api/models', (r) => {
      asked.push((r.request().postDataJSON() as { baseUrl: string }).baseUrl);
      const caps = { reasoning: true, toolCalling: true, vision: false, videoInput: false, audioInput: false, structuredOutput: true, pdfUpload: false, parallelToolCalls: null, batchApi: null };
      return r.fulfill({ json: { ok: true, catalog: { source: 'opencode.ai', fetchedAt: new Date().toISOString(), priceUnit: 'USD per 1M tokens', basic: false, models: [{
        id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', ownedBy: 'deepseek', description: 'Synthetic.', contextLength: 1000000, maxOutputTokens: 384000, inputPerM: 0.66, outputPerM: 1.98, cacheReadPerM: 0.022,
        tieredPricing: true, capabilities: caps, inputModalities: ['text'], outputModalities: ['text'], reasoningEfforts: ['high', 'max'], subscriptionIncluded: true, category: null, privacy: 'Zero data retention',
      }] } } });
    });
    try {
      await signIn(page);
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      const provider = page.getByRole('combobox', { name: /^Provider/ }).first();
      await provider.selectOption({ label: 'OpenCode Go (subscription)' });
      await expect(page.getByLabel(/^Endpoint URL/)).toHaveValue('https://opencode.ai/inference/go/openai/v1');
      await expect(page.getByTestId('opencode-go-note')).toContainText('coding agents');
      // The model of the previous service does not exist here, and the page says so.
      await expect(page.getByText(/^OpenCode has no model called/)).toBeVisible();
      await page.getByLabel(/^API key/).fill('oc_sk_synthetic');
      await page.getByRole('button', { name: 'Check usage limits', exact: true }).click();
      await expect(page.getByTestId('opencode-usage')).toContainText('100% used · limit reached');
      await expect(page.locator('code').filter({ hasText: '.env.local' }).first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`opencode-settings-${name}.png`), fullPage: true });
      await page.getByRole('button', { name: 'Browse models', exact: true }).click();
      await expect(page.getByText('DeepSeek V4 Pro').first()).toBeVisible();
      await expect(page.getByText('Included in subscription').first()).toBeVisible();
      await page.screenshot({ path: info.outputPath(`opencode-models-${name}.png`) });
      // Nothing to compare after the model, so choosing it is enough.
      await page.getByRole('button', { name: 'Use DeepSeek V4 Pro (deepseek-v4-pro)', exact: true }).click();
      await expect(page.getByLabel(/^Model ID/)).toHaveValue('deepseek-v4-pro');
      await expect(page.getByText(/^OpenCode has no model called/)).toHaveCount(0);
      await provider.selectOption({ label: 'OpenCode (pay as you go)' });
      await expect(page.getByLabel(/^Endpoint URL/)).toHaveValue('https://opencode.ai/inference/openai/v1');
      await expect(page.getByTestId('opencode-go-note')).toHaveCount(0);
      expect(asked).toContain('https://opencode.ai/inference/go/openai/v1');
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
