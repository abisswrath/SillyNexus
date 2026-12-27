import { test, expect } from '@playwright/test';
import { APP, openSettings, PROVIDER, setup, signIn } from './support.ts';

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
      // The model of the previous service does not exist here, so the page asks for one.
      await expect(page.getByLabel(/^Model ID/)).toHaveValue('');
      await expect(page.getByText(/^Choose a model for this connection/)).toBeVisible();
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
      await expect(page.getByText(/^Choose a model for this connection/)).toHaveCount(0);
      await provider.selectOption({ label: 'OpenCode (pay as you go)' });
      await expect(page.getByLabel(/^Endpoint URL/)).toHaveValue('https://opencode.ai/inference/openai/v1');
      await expect(page.getByTestId('opencode-go-note')).toHaveCount(0);
      // Each service gets its own model back.
      await provider.selectOption({ label: 'NanoGPT' });
      await expect(page.getByLabel(/^Model ID/)).toHaveValue('z-ai/glm-5.3-flash-uncensored');
      await provider.selectOption({ label: 'OpenCode Go (subscription)' });
      await expect(page.getByLabel(/^Model ID/)).toHaveValue('deepseek-v4-pro');
      expect(asked).toContain('https://opencode.ai/inference/go/openai/v1');
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

test('a story made for another service gets all its choices back after using OpenCode', async ({ page }) => {
  await page.route('**/api/models', (r) => r.fulfill({ json: { ok: false, code: 'unreachable', message: 'Synthetic: no list.' } }));
  await page.route('**/api/opencode-usage', (r) => r.fulfill({ json: { ok: false, message: 'Synthetic: no key.' } }));
  await setup(page, 'service switch', { opening: 'The lamp is lit.' });
  await openSettings(page);
  const tab = (name: string) => page.getByRole('tab', { name, exact: true }).click();
  const provider = page.getByRole('combobox', { name: /^Provider/ }).first();
  const narrator = page.getByRole('button', { name: /Browse models, prices/ }), picker = page.getByRole('button', { name: /Choose the media picker model/ });
  const custom = async (id: string) => {
    await page.getByRole('button', { name: 'Custom ID', exact: true }).click();
    await page.getByRole('textbox', { name: 'Model ID', exact: true }).fill(id);
    await page.getByRole('button', { name: 'Use ID', exact: true }).click();
  };
  await narrator.click();
  await custom('vendor/narrator');
  await expect(narrator).toContainText('vendor/narrator');
  await tab('Visuals');
  await picker.click();
  await custom('vendor/painter');
  await expect(picker).toContainText('vendor/painter');

  await tab('Connection');
  await provider.selectOption({ label: 'OpenCode Go (subscription)' });
  await page.getByLabel(/^Model ID/).fill('deepseek-v4-pro');
  await tab('Overview');
  await expect(narrator).toContainText('deepseek-v4-pro');
  await expect(page.getByText('This story also has vendor/narrator', { exact: false })).toBeVisible();
  await tab('Visuals');
  await expect(picker).toContainText('deepseek-v4-pro');
  // Changing another picture setting here must not save the borrowed model.
  await page.getByLabel(/^Picker output limit/).selectOption('1024');

  await tab('Connection');
  await page.getByLabel(/^Endpoint URL/).fill(`${PROVIDER}/v1`);
  await tab('Visuals');
  await expect(picker).toContainText('vendor/painter');
  await expect(page.getByLabel(/^Picker output limit/)).toHaveValue('1024');
  await tab('Overview');
  await expect(narrator).toContainText('vendor/narrator');
  await expect(page.getByText('This story also has', { exact: false })).toHaveCount(0);
});

test('a key typed in the setup never reaches the provider connected until then', async ({ page }) => {
  const KEY = 'oc_sk_synthetic_setup_key';
  const balance: string[] = [];
  await page.route('**/api/balance', (r) => { balance.push(r.request().postData() ?? ''); return r.fulfill({ json: { ok: false, code: 'unreachable', message: 'Synthetic: no balance.' } }); });
  // The password option only shows on a server that can be opened to other devices.
  await page.route('**/api/health', async (r) => { const res = await r.fetch(); return r.fulfill({ response: res, json: { ...(await res.json() as object), remote: true } }); });
  await page.route('**/api/remote', (r) => r.fulfill({ status: 409, json: { ok: false, error: { code: 'fixed', message: 'Synthetic: fixed by the environment.' } } }));
  await signIn(page);
  const setupCard = page.locator('details.connect-wizard');
  if (await setupCard.getAttribute('open') === null) await setupCard.locator('summary').click();
  await setupCard.getByRole('radio', { name: /^OpenCode/ }).click();
  await expect(setupCard.getByTestId('opencode-go-note')).toBeVisible();
  await setupCard.getByLabel(/^API key/).fill(KEY);
  await setupCard.getByLabel(/^Remember the key/).uncheck();
  await setupCard.getByLabel(/^Model/).fill('deepseek-v4-pro');
  await setupCard.getByLabel('Require a server login password').check();
  await setupCard.getByLabel(/^Server access passphrase/).fill('synthetic server passphrase');
  await setupCard.getByRole('button', { name: 'Use this connection', exact: true }).click();
  await expect(setupCard.getByText('Synthetic: fixed by the environment.')).toBeVisible();
  // The balance is checked 0.8 s after a key changes.
  await page.waitForTimeout(1500);
  expect(balance.join()).not.toContain(KEY);
  await setupCard.getByLabel('Require a server login password').uncheck();
  await setupCard.getByRole('button', { name: 'Use this connection', exact: true }).click();
  await expect(setupCard).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('sillynexus.settings.v1') ?? '{}') as object)).toMatchObject({ preset: 'opencode', model: 'deepseek-v4-pro' });
  await page.waitForTimeout(1500);
  expect(balance.join()).not.toContain(KEY);
});
