import { test, expect, type Page } from '@playwright/test';
import { setup, openSettings, closeSettings, selectModel, finishReveal, reloadAndUnlock, PROVIDER } from './support.ts';

const OPENROUTER = 'https://openrouter.ai/api/v1';
const OTHER = `${PROVIDER}/v1`;
const KEY = 'synthetic-browser-key';
const FIXED = (tag: string) => ({ only: [tag], allow_fallbacks: false });

const prices = (input: number, output: number) => ({ input, output, cacheRead: null });
const option = (id: string, name: string, quantization: string) => ({
  id, name, available: null, prices: prices(0.4, 1.2), quantization, tps: null, ttftMs: 800,
  cacheReadRate: null, supportsPromptCaching: null, maxInputTokens: 128000, maxOutputTokens: 8000, reasoningEfforts: null,
  privacy: { classification: null, retainsPrompts: null, training: null }, region: null, uptimePct: 99.2, tokenizer: null,
});
const DISCOVERY = {
  ok: true,
  discovery: {
    supportsProviderSelection: true,
    auto: { prices: prices(null as never, null as never), tps: null, ttftMs: null, cacheReadRate: null },
    providers: [option('streamlake/fp8', 'StreamLake', 'fp8'), option('baidu/fp8', 'Baidu', 'fp8')],
  },
};
const CAPS = { reasoning: null, toolCalling: null, vision: null, videoInput: null, audioInput: null, structuredOutput: null, pdfUpload: null, parallelToolCalls: null, batchApi: null };
const CATALOG = {
  ok: true,
  catalog: {
    models: ['acme/alpha-one', 'acme/beta-two', 'acme/gamma-three:free'].map((id) => ({
      id, name: `Mock ${id}`, ownedBy: null, description: 'Synthetic fixture.', contextLength: 32000, maxOutputTokens: 4000,
      inputPerM: 0.5, outputPerM: 1.5, cacheReadPerM: null, tieredPricing: false, capabilities: CAPS, inputModalities: null,
      outputModalities: null, reasoningEfforts: null, subscriptionIncluded: null, category: null,
    })),
    source: 'synthetic', fetchedAt: '2026-01-01T00:00:00.000Z', priceUnit: 'USD per 1M tokens', basic: false,
  },
};

interface Sent { provider?: unknown; model?: string; tools?: unknown; tool_choice?: unknown }

async function useEndpoint(page: Page, url: string) {
  await openSettings(page);
  await page.getByRole('tab', { name: 'Connection', exact: true }).click();
  await page.getByLabel(/^Endpoint URL/).fill(url);
  await page.getByLabel(/^API key/).fill(KEY);
  await closeSettings(page);
}

const region = (page: Page, label: string) => page.getByRole('region', { name: `${label} provider` });
async function choose(page: Page, label: string, option: RegExp) {
  const r = region(page, label);
  await r.scrollIntoViewIfNeeded();
  await r.locator('.pp-card').click();
  await r.getByRole('button', { name: option }).click();
}
async function overflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
}
async function openMemory(page: Page) {
  await page.getByRole('button', { name: 'Quick commands', exact: true }).click();
  await page.getByRole('button', { name: 'Chapters and memory', exact: true }).click();
  await expect(page.getByLabel('Turns per chapter')).toBeVisible();
}
async function tab(page: Page, name: string) {
  await openSettings(page);
  await page.getByRole('tab', { name, exact: true }).click();
}

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['360', { width: 360, height: 800 }],
] as const) {
  test(`OpenRouter media and manual-summary requests carry strict routing (${name})`, async ({ page }) => {
    test.setTimeout(240_000);
    page.setDefaultTimeout(15_000);
    await page.setViewportSize(viewport);
    await setup(page, `openrouter-wire-${name}`);
    await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
    await finishReveal(page);

    const bodies: (Sent & { messages?: { content?: string }[]; functions?: unknown })[] = [];
    await page.route(/openrouter\.ai/, (route) => route.abort());
    await page.route('**/api/model-providers', (route) => route.fulfill({ json: DISCOVERY }));
    await page.route('**/api/models', (route) => route.fulfill({ json: CATALOG }));
    await page.route('**/api/balance', (route) => route.fulfill({ json: { ok: false, code: 'unreachable', message: 'Synthetic: no balance.' } }));
    await page.route('**/api/generate', (route) => {
      const sent = (route.request().postDataJSON() as { body: (typeof bodies)[number] }).body;
      bodies.push(sent);
      const content = sent.model === 'acme/beta-two'
        ? JSON.stringify({ foreground: 'none', background: 'simple:hall' })
        : 'The synthetic narrator answers with a calm, steady paragraph about the rain.';
      const response = { ok: true, content, reasoning: null, toolCalls: [], usage: null, providerExtras: {}, model: sent.model ?? 'm', requestId: 'req-synthetic', finishReason: 'stop', request: { url: OPENROUTER, body: '' } };
      const lines = [{ type: 'start', requestId: 'req-synthetic' }, { type: 'delta', delta: { content: response.content } }, { type: 'result', response }];
      return route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: lines.map((l) => `${JSON.stringify(l)}\n`).join('') });
    });
    const isSummary = (b: (typeof bodies)[number]) => !!b.messages?.[0]?.content?.includes('Turns to summarize:');
    const noTools = (b: (typeof bodies)[number]) => { for (const k of ['tools', 'tool_choice', 'functions', 'function_call']) expect(b).not.toHaveProperty(k); };
    const send = async (text: string) => {
      const mark = bodies.length;
      await page.locator('#draft').fill(text);
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await expect.poll(() => bodies.length).toBeGreaterThan(mark);
      await expect(page.getByRole('button', { name: 'Stop request', exact: true })).toHaveCount(0, { timeout: 30000 });
      await expect(page.getByRole('button', { name: 'Show full reply', exact: true })).toHaveCount(0, { timeout: 30000 });
      return bodies.slice(mark);
    };

    await useEndpoint(page, OPENROUTER);
    await tab(page, 'Overview');
    await page.locator('.model-card').first().click();
    await selectModel(page, 'acme/gamma-three:free');
    await page.getByRole('tab', { name: 'Connection', exact: true }).click();
    await page.getByLabel(/^Model ID/).fill('acme/gamma-three:free');
    await page.getByTestId('settings-defaults').scrollIntoViewIfNeeded();
    await choose(page, 'Default', /StreamLake/);
    await closeSettings(page);
    // An explicit story model does not inherit Settings' provider; the narrator gets its own fixed choice.
    await tab(page, 'Overview');
    await choose(page, 'Narration', /StreamLake/);
    await expect(region(page, 'Narration').locator('.pp-card')).toContainText('StreamLake · fixed');
    await closeSettings(page);

    // Media picker: its own fixed tag, distinct from the narrator's.
    await tab(page, 'Visuals');
    await page.getByRole('switch', { name: 'AI media picker' }).check();
    await page.getByRole('button', { name: /Choose the media picker model/ }).click();
    await selectModel(page, 'acme/beta-two');
    await choose(page, 'Media picker', /Baidu/);
    await closeSettings(page);
    let sent = await send('Media fixed turn.');
    expect(sent).toHaveLength(2);
    expect(sent[0]!.model).toBe('acme/gamma-three:free');
    expect(sent[0]!.provider).toEqual(FIXED('streamlake/fp8'));
    expect(sent[1]!.model).toBe('acme/beta-two');
    expect(sent[1]!.provider).toEqual(FIXED('baidu/fp8'));
    expect(sent[1]!.provider).not.toHaveProperty('order');
    sent.forEach(noTools);

    await tab(page, 'Visuals');
    await choose(page, 'Media picker', /^Auto/);
    await closeSettings(page);
    sent = await send('Media Auto turn.');
    expect(sent).toHaveLength(2);
    expect(sent[0]!.provider).toEqual(FIXED('streamlake/fp8'));
    expect(sent[1]).not.toHaveProperty('provider');
    sent.forEach(noTools);
    await tab(page, 'Visuals');
    await page.getByRole('switch', { name: 'AI media picker' }).uncheck();
    await closeSettings(page);

    // Manual summary: its own tag, never the narrator route.
    await openMemory(page);
    await page.locator('.memory-panel .model-card').click();
    await selectModel(page, 'acme/alpha-one');
    await page.getByLabel('Turns per chapter').fill('5');
    await page.getByLabel('Turns per chapter').blur();
    await choose(page, 'Summary', /Baidu/);
    await page.keyboard.press('Escape');
    for (let k = 0; k < 24; k++) await send(`Scene ${k}`);
    const mark = bodies.length;
    await openMemory(page);
    await page.getByRole('button', { name: /Package .*now/ }).first().click();
    await expect(page.locator('details.chapter').first()).toBeVisible();
    const summaries = bodies.slice(mark).filter(isSummary);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]!.model).toBe('acme/alpha-one');
    expect(summaries[0]!.provider).toEqual(FIXED('baidu/fp8'));
    expect(summaries[0]!.provider).not.toHaveProperty('order');
    noTools(summaries[0]!);
    await overflow(page);

    // Summary Auto omits routing even though narration stays fixed.
    await choose(page, 'Summary', /^Auto/);
    await page.keyboard.press('Escape');
    for (let k = 0; k < 5; k++) await send(`More ${k}`);
    const mark2 = bodies.length;
    await openMemory(page);
    await page.getByRole('button', { name: /Package .*now/ }).first().click();
    await expect(page.locator('details.chapter')).toHaveCount(2);
    expect(bodies.slice(mark2).filter(isSummary)).toHaveLength(1);
    const auto = bodies.slice(mark2).filter(isSummary)[0]!;
    expect(auto).not.toHaveProperty('provider');
    noTools(auto);
  });

  test(`OpenRouter provider menus for every role (${name})`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize(viewport);
    const { title } = await setup(page, `openrouter-${name}`);
    await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
    await finishReveal(page);

    const bodies: Sent[] = [];
    const leaks: string[] = [];
    await page.route(/openrouter\.ai/, (route) => { leaks.push(route.request().url()); return route.abort(); });
    await page.route('**/api/model-providers', (route) => route.fulfill({ json: DISCOVERY }));
    await page.route('**/api/models', (route) => route.fulfill({ json: CATALOG }));
    await page.route('**/api/balance', (route) => route.fulfill({ json: { ok: false, code: 'unreachable', message: 'Synthetic: no balance.' } }));
    await page.route('**/api/generate', (route) => {
      const sent = (route.request().postDataJSON() as { body: Sent }).body;
      bodies.push(sent);
      const response = { ok: true, content: 'The synthetic narrator answers with a calm, steady paragraph about the rain.', reasoning: null, toolCalls: [], usage: null, providerExtras: {}, model: sent.model ?? 'm', requestId: 'req-synthetic', finishReason: 'stop', request: { url: OPENROUTER, body: '' } };
      const lines = [{ type: 'start', requestId: 'req-synthetic' }, { type: 'delta', delta: { content: response.content } }, { type: 'result', response }];
      return route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: lines.map((l) => `${JSON.stringify(l)}\n`).join('') });
    });
    const send = async (text: string) => {
      const mark = bodies.length;
      await page.locator('#draft').fill(text);
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Show full reply', exact: true })).toHaveCount(0, { timeout: 30000 });
      await expect(page.getByRole('button', { name: 'Stop request', exact: true })).toHaveCount(0);
      const sent = bodies.slice(mark);
      expect(sent.length).toBeGreaterThan(0);
      for (const b of sent) { expect(b).not.toHaveProperty('tools'); expect(b).not.toHaveProperty('tool_choice'); }
      return sent[0]!;
    };

    await useEndpoint(page, OPENROUTER);

    // Default (Settings) narration provider, full advertised slash tag.
    await tab(page, 'Connection');
    const defaults = page.getByTestId('settings-defaults');
    await defaults.scrollIntoViewIfNeeded();
    await choose(page, 'Default', /StreamLake/);
    await expect(defaults.getByRole('region', { name: 'Default provider' }).locator('.pp-card')).toContainText('StreamLake · fixed');
    await overflow(page);
    await closeSettings(page);
    expect((await send('Default fixed turn.')).provider).toEqual(FIXED('streamlake/fp8'));

    // Story narration: inherits, then explicit Auto omits routing, then its own fixed choice.
    await tab(page, 'Overview');
    await expect(region(page, 'Narration').locator('.pp-card')).toContainText('From Settings');
    await choose(page, 'Narration', /^Auto/);
    await expect(region(page, 'Narration').locator('.pp-card')).toContainText('Auto for this story');
    await closeSettings(page);
    expect(await send('Story Auto turn.')).not.toHaveProperty('provider');
    await tab(page, 'Overview');
    await choose(page, 'Narration', /Baidu/);
    await expect(region(page, 'Narration').locator('.pp-card')).toContainText('Baidu · fixed');
    await closeSettings(page);
    expect((await send('Story fixed turn.')).provider).toEqual(FIXED('baidu/fp8'));

    // Independent media picker and summary pickers.
    await tab(page, 'Visuals');
    await choose(page, 'Media picker', /StreamLake/);
    await expect(region(page, 'Media picker').locator('.pp-card')).toContainText('StreamLake · fixed');
    await overflow(page);
    await closeSettings(page);
    await openMemory(page);
    await choose(page, 'Summary', /Baidu/);
    await expect(region(page, 'Summary').locator('.pp-card')).toContainText('Baidu · fixed');
    await overflow(page);
    await page.keyboard.press('Escape');

    // Saved and reopened: every role keeps its own choice.
    await reloadAndUnlock(page, title);
    await tab(page, 'Overview');
    await expect(region(page, 'Narration').locator('.pp-card')).toContainText('Baidu · fixed');
    await page.getByRole('tab', { name: 'Visuals', exact: true }).click();
    await expect(region(page, 'Media picker').locator('.pp-card')).toContainText('StreamLake · fixed');
    await closeSettings(page);
    await openMemory(page);
    await expect(region(page, 'Summary').locator('.pp-card')).toContainText('Baidu · fixed');
    await choose(page, 'Summary', /^Auto/);
    await expect(region(page, 'Summary').locator('.pp-card')).toContainText('Auto · OpenRouter chooses');
    await page.keyboard.press('Escape');
    await tab(page, 'Visuals');
    await choose(page, 'Media picker', /^Auto/);
    await expect(region(page, 'Media picker').locator('.pp-card')).toContainText('Auto · OpenRouter chooses');
    await closeSettings(page);

    // A changed model drops the story choice; a changed connection leaves it stale and blocks sending.
    await tab(page, 'Overview');
    await page.locator('.model-card').first().click();
    await selectModel(page, 'acme/beta-two');
    if (!(await region(page, 'Narration').count())) await tab(page, 'Overview');
    await expect(region(page, 'Narration').locator('.pp-card')).toContainText('Auto · OpenRouter chooses');
    await choose(page, 'Narration', /Baidu/);
    await closeSettings(page);
    await useEndpoint(page, OTHER);
    await tab(page, 'Overview');
    await expect(region(page, 'Narration').locator('.pp-card')).toContainText('Baidu · chosen for another model or connection');
    await closeSettings(page);
    const before = bodies.length;
    await page.locator('#draft').fill('Should not be sent.');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(page.getByText(/belongs to another model or connection/).first()).toBeVisible();
    expect(bodies).toHaveLength(before);
    expect(leaks).toEqual([]);
  });
}
