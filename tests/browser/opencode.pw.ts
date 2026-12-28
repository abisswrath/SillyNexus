import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { APP, createStory, finishReply, openLibrary, openSettings, PROVIDER, setup, signIn } from './support.ts';

/** Changes what the stand-in for OpenCode does, and returns what it was asked. */
const openCode = async (page: Page, set: object = {}) =>
  await (await page.request.post(`${PROVIDER}/__test/opencode`, { data: set })).json() as { url: string; headers: Record<string, string>; body: { model?: string } }[];

/** Picks OpenCode in the first setup, which folds away when stories arrive from the server until something is picked. */
async function chooseOpenCode(page: Page) {
  const card = page.locator('details.connect-wizard'), choice = card.getByRole('radio', { name: /^OpenCode/ });
  await expect(async () => {
    if (!await choice.isVisible()) await card.locator('summary').click({ timeout: 1000 });
    await choice.click({ timeout: 1000 });
  }).toPass();
  return card;
}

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
      await provider.selectOption({ label: 'OpenCode Go or Go Plus (subscription)' });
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
      await provider.selectOption({ label: 'OpenCode Go or Go Plus (subscription)' });
      await expect(page.getByLabel(/^Model ID/)).toHaveValue('deepseek-v4-pro');
      expect(asked).toContain('https://opencode.ai/inference/go/openai/v1');
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 360, height: 800 }]] as const) {
  test(`${name}: an OpenCode account is connected in the first setup, plays a story and is disconnected`, async ({ browser }, info) => {
    const context = await browser.newContext({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', reducedMotion: 'reduce', baseURL: APP });
    await context.route('https://opencode.ai/**', (r) => r.fulfill({ contentType: 'text/html', body: '<h1>Synthetic approval page</h1>' }));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const shot = async (what: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), what).toBe(true);
      await page.screenshot({ path: info.outputPath(`opencode-account-${what}-${name}.png`) });
    };
    try {
      await openCode(page, { seen: [], approval: 'wait', refusal: null, used: 42, billing: { billing_source: 'go-plus', list_cost: 0.03, allowance: 0.0005 } });
      await signIn(page);
      const card = await chooseOpenCode(page);
      const account = card.getByTestId('opencode-account');
      await account.getByRole('button', { name: 'Sign in with OpenCode', exact: true }).click();
      await expect(account.getByText('WDJB-MJHT', { exact: true })).toBeVisible();
      await expect(account).toContainText('unknown app');
      await account.scrollIntoViewIfNeeded();
      await shot('code');
      const [approval] = await Promise.all([context.waitForEvent('page'), account.getByRole('link', { name: 'Open OpenCode', exact: true }).click()]);
      expect(approval.url()).toBe('https://opencode.ai/console/device?user_code=WDJB-MJHT');
      await approval.close();
      await openCode(page, { approval: 'approve' });
      await expect(account).toContainText('Connected: Synthetic play · Go Plus');
      // The models of the workspace come by themselves, and the ones it does not allow are explained.
      await expect(card.getByTestId('blocked-models')).toContainText('does not allow DeepSeek V4 Pro');
      await account.scrollIntoViewIfNeeded();
      await shot('connected');
      await card.getByRole('button', { name: 'Use Kimi K3.5 (kimi-k3.5)', exact: true }).click();
      await card.getByRole('button', { name: 'Use this connection', exact: true }).click();
      await expect(card).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'OpenCode Go limits, 5 h: 42%. Check again.', exact: true })).toBeVisible();

      await createStory(page, { title: `Rain with OpenCode ${name}`, opening: 'The lamp is lit.' });
      const send = async (text: string) => {
        await page.locator('.director textarea').first().fill(text);
        await page.getByRole('button', { name: 'Send message', exact: true }).click();
        await finishReply(page);
      };
      await send('I open the shutters.');
      const reply = page.locator('.turn').last();
      await expect(reply).toContainText('Rain taps on the dome.');
      // The narration and the choice of pictures cost $0.03 each. That is 0.1% of the $60 a month, and the 5-hour limit is a fifth of the month.
      await expect(reply.locator('.turn-metrics summary').first()).toContainText('0.5% of 5 h');
      await shot('reply');
      const sent = (await openCode(page)).filter((s) => s.url.endsWith('/chat/completions'));
      expect(sent.length).toBeGreaterThan(0);
      for (const s of sent) expect(s.headers).toMatchObject({ 'user-agent': expect.stringMatching(/^SillyNexus\//), 'x-opencode-org-id': 'wrk_play', 'x-opencode-session': expect.stringMatching(/^sn_s/) });
      // One conversation, whatever the request is for.
      expect(new Set(sent.map((s) => s.headers['x-opencode-session'])).size).toBe(1);

      await openCode(page, { billing: { billing_source: 'balance', list_cost: 0.03 } });
      await send('I wait.');
      await expect(page.getByText('OpenCode is charging your balance', { exact: false })).toBeVisible();
      await expect(page.locator('.turn').last().locator('.turn-metrics summary').first()).toContainText('from your balance');
      // Refusals say what to do, with OpenCode's own page to do it on.
      await openCode(page, { refusal: { status: 429, body: { type: 'error', error: { type: 'GoUsageLimitError', message: 'Limit.' }, metadata: { product: 'go-plus', limitName: '5 hour', resetsAt: new Date(Date.now() + 90 * 60_000).toISOString(), action: { kind: 'extra_usage', url: 'https://opencode.ai/console/wrk_play/go' } } } } });
      await send('I wait again.');
      const refused = page.locator('.director [role="alert"]').first();
      await expect(refused).toContainText('Your OpenCode Go Plus 5-hour limit is used up and resets in about 1 h 30 min.');
      await expect(refused.getByRole('link')).toHaveAttribute('href', 'https://opencode.ai/console/wrk_play/go');
      await shot('limit');

      await openLibrary(page);
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      const connected = page.getByTestId('opencode-account');
      await expect(connected).toContainText('player@example.test');
      await expect(page.getByTestId('opencode-usage')).toContainText('42% used');
      await connected.scrollIntoViewIfNeeded();
      await shot('settings');
      page.once('dialog', (d) => void d.accept());
      await connected.getByRole('button', { name: 'Disconnect', exact: true }).click();
      await expect(connected.getByRole('button', { name: 'Sign in with OpenCode', exact: true })).toBeVisible();
      await expect(connected).toContainText('Disconnected.');
      const limits = page.getByRole('button', { name: /^OpenCode Go limits/ });
      await expect(limits).toHaveCount(0);

      // The approval may arrive when Settings is closed. The header then shows the new account's limits, never the old one's.
      const approveElsewhere = async (press: string, set: object, shown: string) => {
        await connected.getByRole('button', { name: press, exact: true }).click();
        await expect(connected.getByText('WDJB-MJHT', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: '‹ Back to Library', exact: true }).click();
        await expect(connected).toHaveCount(0);
        await openCode(page, { approval: 'approve', ...set });
        await expect(limits).toHaveAccessibleName(`OpenCode Go limits, 5 h: ${shown}. Check again.`, { timeout: 15_000 });
        await page.getByRole('button', { name: 'Settings', exact: true }).click();
      };
      await approveElsewhere('Sign in with OpenCode', { used: 60 }, '60%');
      await approveElsewhere('Use another account or workspace', { used: 71, workspaces: [{ id: 'wrk_two', name: 'Synthetic second', plan: 'go' }], chosen: 'wrk_two' }, '71%');
      await expect(connected).toContainText('Connected: Synthetic second · Go');
      expect(errors).toEqual([]);
    } finally {
      // The next test must not find this account, even when something above failed.
      await openCode(page, { refusal: null, workspaces: [{ id: 'wrk_play', name: 'Synthetic play', plan: 'go-plus' }], chosen: 'wrk_play' }).catch(() => undefined);
      await page.request.delete('/api/opencode-account', { headers: { origin: APP } }).catch(() => undefined);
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
  await provider.selectOption({ label: 'OpenCode Go or Go Plus (subscription)' });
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
  const setupCard = await chooseOpenCode(page);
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
