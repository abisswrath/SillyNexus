import { test, expect, type Page } from '@playwright/test';
import { setup, openSettings, closeSettings, selectModel, finishReveal, PROVIDER } from './support.ts';

const NANO = 'https://api.nano-gpt.com/api/v1';
const TEST_PROVIDER = `${PROVIDER}/v1`;
const KEY = 'synthetic-browser-key';

const prices = (input: number, output: number, cacheRead: number) => ({ input, output, cacheRead });
const option = (id: string, name: string, quantization: string | undefined, retains: boolean) => ({
  id, name, available: true, prices: prices(0.4, 1.2, 0.04), quantization: quantization ?? null, tps: 45.7, ttftMs: 800,
  cacheReadRate: 0.5, supportsPromptCaching: true, maxInputTokens: 128000, maxOutputTokens: 8000, reasoningEfforts: null,
  privacy: { classification: null, retainsPrompts: retains, training: false }, region: { code: 'US', label: 'United States' },
  uptimePct: 99.2, tokenizer: null,
});
const DISCOVERY = {
  ok: true,
  discovery: {
    supportsProviderSelection: true,
    auto: { prices: prices(0.5, 1.5, 0.05), tps: 120, ttftMs: 500, cacheReadRate: 0.4 },
    providers: [option('alpha-open', 'Alpha open', undefined, true), option('beta-fp4', 'Beta fp4', 'fp4', false)],
  },
};
const CAPS = { reasoning: null, toolCalling: null, vision: null, videoInput: null, audioInput: null, structuredOutput: null, pdfUpload: null, parallelToolCalls: null, batchApi: null };
const CATALOG = {
  ok: true,
  catalog: {
    models: ['mock-primary', 'mock-other'].map((id) => ({
      id, name: `Mock ${id}`, ownedBy: null, description: 'Synthetic fixture.', contextLength: 32000, maxOutputTokens: 4000,
      inputPerM: 0.5, outputPerM: 1.5, cacheReadPerM: null, tieredPricing: false, capabilities: CAPS, inputModalities: null,
      outputModalities: null, reasoningEfforts: null, subscriptionIncluded: null, category: null,
    })),
    source: 'synthetic', fetchedAt: '2026-01-01T00:00:00.000Z', priceUnit: 'USD per 1M tokens', basic: false,
  },
};

interface Sent { provider?: unknown; model?: string }


async function useEndpoint(page: Page, url: string) {
  await openSettings(page);
  await page.getByRole('tab', { name: 'Connection', exact: true }).click();
  await page.getByLabel(/^Endpoint URL/).fill(url);
  await page.getByLabel(/^API key/).fill(KEY);
  await closeSettings(page);
}

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`fixed provider: choose, send, reset and bind (${name})`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await setup(page, `providers-${name}`);
    await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
    await finishReveal(page);

    const bodies: Sent[] = [];
    const leaks: string[] = [];
    await page.route(/nano-gpt\.com/, (route) => { leaks.push(route.request().url()); return route.abort(); });
    await page.route('**/api/model-providers', (route) => route.fulfill({ json: DISCOVERY }));
    await page.route('**/api/models', (route) => route.fulfill({ json: CATALOG }));
    await page.route('**/api/balance', (route) => route.fulfill({ json: { ok: false, code: 'unreachable', message: 'Synthetic: no balance.' } }));
    await page.route('**/api/generate', (route) => {
      const sent = (route.request().postDataJSON() as { body: Sent }).body;
      bodies.push(sent);
      const response = { ok: true, content: 'The synthetic narrator answers with a calm, steady paragraph about the rain.', reasoning: null, toolCalls: [], usage: null, providerExtras: {}, model: sent.model ?? 'm', requestId: 'req-synthetic', finishReason: 'stop', request: { url: NANO, body: '' } };
      const lines = [{ type: 'start', requestId: 'req-synthetic' }, { type: 'delta', delta: { content: response.content } }, { type: 'result', response }];
      return route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: lines.map((l) => `${JSON.stringify(l)}\n`).join('') });
    });

    const send = async (text: string) => {
      const mark = bodies.length;
      await page.locator('#draft').fill(text);
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Show full reply', exact: true })).toHaveCount(0, { timeout: 30000 });
      await expect(page.getByRole('button', { name: 'Stop request', exact: true })).toHaveCount(0);
      return bodies.slice(mark);
    };
    const picker = () => page.getByRole('region', { name: 'Narration provider' });
    const card = () => picker().locator('.pp-card');
    const choose = async (label: RegExp) => {
      await card().click();
      await picker().getByRole('button', { name: label }).click();
    };

    await useEndpoint(page, NANO);
    await openSettings(page);
    await card().click();
    await expect(picker().locator('.pp-note')).toContainText('billed pay-as-you-go');
    await expect(picker().getByText('Precision unknown')).toHaveCount(1);
    await expect(picker().getByText(/Cache read/).first()).toBeVisible();
    await picker().scrollIntoViewIfNeeded();
    const shot = process.env.SN_SHOT_DIR ? `${process.env.SN_SHOT_DIR}/${name}-providers.png` : testInfo.outputPath(`${name}-providers.png`);
    await page.screenshot({ path: shot, animations: 'disabled' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);

    await picker().getByRole('button', { name: /Beta fp4/ }).click();
    await expect(card()).toContainText('Beta fp4 · fixed, pay-as-you-go');
    await closeSettings(page);
    const fixedTurn = await send('First fixed turn.');
    expect(fixedTurn[0]?.provider).toBe('beta-fp4');

    await openSettings(page);
    await card().click();
    await picker().getByRole('button', { name: /^Auto · NanoGPT chooses/ }).click();
    await expect(card()).toContainText(/Auto(?: for this story)? · NanoGPT chooses/);
    await closeSettings(page);
    const autoTurn = await send('Back on Auto.');
    expect(autoTurn.length).toBeGreaterThan(0);
    for (const b of autoTurn) expect(b).not.toHaveProperty('provider');

    await openSettings(page);
    await choose(/Alpha open/);
    await expect(card()).toContainText('Alpha open · fixed');
    await page.locator('.model-card').first().click();
    await selectModel(page, 'mock-other');
    await expect(card()).toContainText(/Auto(?: for this story)? · NanoGPT chooses/);
    await closeSettings(page);
    const otherTurn = await send('Another model.');
    expect(otherTurn.length).toBeGreaterThan(0);
    for (const b of otherTurn) expect(b).not.toHaveProperty('provider');
    expect(otherTurn.some((b) => b.model === 'mock-other')).toBe(true);

    await openSettings(page);
    await choose(/Beta fp4/);
    await closeSettings(page);
    await useEndpoint(page, TEST_PROVIDER);
    await openSettings(page);
    await expect(card()).toContainText('Beta fp4 · chosen for another model or connection');
    await expect(picker().getByRole('button', { name: 'Switch back to Auto', exact: true })).toBeEnabled();
    await closeSettings(page);
    const before = bodies.length;
    await page.locator('#draft').fill('Should not be sent.');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(page.getByText(/belongs to another model or connection/).first()).toBeVisible();
    expect(bodies).toHaveLength(before);
    expect(leaks).toEqual([]);
  });
}
