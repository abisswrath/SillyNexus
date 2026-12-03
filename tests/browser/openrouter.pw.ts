import { test, expect, type Page } from '@playwright/test';
import { signIn, createStory, openSettings, closeSettings, selectModel } from './support.ts';

// Synthetic only: the local /api routes are mocked, so nothing reaches openrouter.ai.
const OR_URL = 'https://openrouter.ai/api/v1';
const KEY_1 = 'sk-or-v1-synthetic-browser-key-one';
const KEY_2 = 'sk-or-v1-synthetic-browser-key-two';
const CAPS = { reasoning: true, toolCalling: null, vision: null, videoInput: null, audioInput: null, structuredOutput: null, pdfUpload: null, parallelToolCalls: null, batchApi: null };
const CATALOG = {
  ok: true,
  catalog: {
    models: ['synthetic-vendor/story-model', 'synthetic-vendor/other-model'].map((id) => ({
      id, name: `Synthetic ${id}`, ownedBy: null, description: 'Synthetic fixture.', contextLength: 64000, maxOutputTokens: 8000,
      inputPerM: 0.5, outputPerM: 1.5, cacheReadPerM: null, tieredPricing: false, capabilities: CAPS, inputModalities: ['text'],
      outputModalities: ['text'], reasoningEfforts: ['none', 'low', 'medium', 'high'], subscriptionIncluded: null, category: null,
    })),
    source: 'synthetic', fetchedAt: '2026-01-01T00:00:00.000Z', priceUnit: 'USD per 1M tokens', basic: false,
  },
};

const noOverflow = async (page: Page) => {
  const bad = await page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const clipped = dialog ? Array.from(dialog.querySelectorAll<HTMLElement>('button, .hint, input, select')).filter((el) => {
      if (el.closest('[role=tablist]')) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1);
    }).map((el) => (el.textContent || el.tagName).slice(0, 30)) : [];
    return { page: document.documentElement.scrollWidth > window.innerWidth, clipped };
  });
  expect(bad).toEqual({ page: false, clipped: [] });
};

for (const [name, viewport] of [['360', { width: 360, height: 800 }], ['1280', { width: 1280, height: 900 }]] as const) {
  test(`OpenRouter server key save, replace, remove and catalogue (${name}px)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const keyCalls: { method: string; body: string | null }[] = [];
    const modelBodies: { baseUrl: string; apiKey: string }[] = [];
    await page.route((url) => url.pathname === '/api/server-key' && url.searchParams.get('provider') === 'openrouter', (route) => {
      keyCalls.push({ method: route.request().method(), body: route.request().postData() });
      return route.fulfill({ json: { ok: true } });
    });
    await page.route('**/api/models', (route) => {
      modelBodies.push(JSON.parse(route.request().postData() ?? '{}'));
      return route.fulfill({ json: CATALOG });
    });
    await page.route('**/api/balance', (route) => route.fulfill({ json: { ok: false, code: 'unreachable', message: 'Synthetic: no balance.' } }));
    await signIn(page);
    await createStory(page, { title: `OpenRouter ${name}` });

    await openSettings(page);
    await page.getByRole('tab', { name: 'Connection', exact: true }).click();
    await page.getByRole('combobox', { name: /^Provider/ }).first().selectOption('openrouter');
    await expect(page.getByLabel(/^Endpoint URL/)).toHaveValue(OR_URL);
    await expect(page.getByTestId('settings-defaults')).toContainText('Auto lets OpenRouter choose the upstream provider.');
    await expect(page.getByText(/OPENROUTER_API_KEY/)).toBeVisible();

    const key = page.getByLabel(/^API key/);
    const save = page.getByRole('button', { name: 'Save OpenRouter key on server (permanent)', exact: true });
    await expect(save).toBeDisabled();
    await key.fill(KEY_1);
    await save.click();
    const replace = page.getByRole('button', { name: 'Replace saved OpenRouter key on server', exact: true });
    await expect(replace).toBeVisible();
    await expect(page.getByText(/^Saved on this computer\./)).toBeVisible();
    await expect(page.getByText(/An OpenRouter key saved on the server \(\.env\.local\) will be used/)).toBeVisible();
    await expect(key).toHaveValue('');
    await expect(key).toHaveAttribute('placeholder', 'Using the saved server key');
    expect(keyCalls).toEqual([{ method: 'PUT', body: JSON.stringify({ apiKey: KEY_1 }) }]);
    await noOverflow(page);

    await key.fill(KEY_2);
    await replace.click();
    await expect(page.getByText(/^The previous OpenRouter key was replaced\. Saved on this computer\./)).toBeVisible();
    expect(keyCalls[1]).toEqual({ method: 'PUT', body: JSON.stringify({ apiKey: KEY_2 }) });

    // The catalogue loads through the saved server key: the browser sends no key.
    await page.getByRole('tab', { name: 'Overview', exact: true }).click();
    await page.getByRole('button', { name: /Browse models, prices/ }).click();
    await expect(page.getByRole('list', { name: 'Models', exact: true }).getByRole('article')).toHaveCount(2);
    await noOverflow(page);
    await selectModel(page, 'synthetic-vendor/other-model');
    await expect(page.getByRole('button', { name: /synthetic-vendor\/other-model.*Browse models/ })).toBeVisible();
    expect(modelBodies.length).toBeGreaterThan(0);
    expect(modelBodies.at(-1)).toEqual({ baseUrl: OR_URL, apiKey: '' });
    expect(JSON.stringify(modelBodies)).not.toContain(KEY_2);

    await page.getByRole('tab', { name: 'Connection', exact: true }).click();
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Remove saved OpenRouter key', exact: true }).click();
    await expect(page.getByText('The saved OpenRouter key was removed from the server.')).toBeVisible();
    await expect(save).toBeVisible();
    expect(keyCalls.at(-1)).toEqual({ method: 'DELETE', body: null });
    await closeSettings(page);
  });
}
