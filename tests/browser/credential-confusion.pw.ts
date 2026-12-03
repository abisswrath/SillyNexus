import { test, expect } from '@playwright/test';
import { signIn, createStory, openSettings } from './support.ts';

// Synthetic only. /api/server-key is mocked to answer as the real server does for a value equal to the access
// passphrase (server/app.ts); the real rejection is covered by tests/sn032-credential-confusion.test.ts.
// This simulates the login passphrase landing in the API field; it does not reproduce a password manager.
const PASSPHRASE = 'synthetic-browser-passphrase';
const FAKE_KEY = 'sk-or-v1-synthetic-inference-key';
const REJECTION = 'That value is the SillyNexus access passphrase, not a provider API key. Use the key issued by the provider; the passphrase is never sent to a provider.';

test('login passphrase typed into the API key field is rejected and the saved key is kept', async ({ page }) => {
  const keyCalls: { method: string; body: string | null }[] = [];
  await page.route((url) => url.pathname === '/api/server-key' && url.searchParams.get('provider') === 'openrouter', (route) => {
    const body = route.request().postData();
    keyCalls.push({ method: route.request().method(), body });
    if (body && (JSON.parse(body) as { apiKey?: string }).apiKey === PASSPHRASE) {
      return route.fulfill({ status: 400, json: { ok: false, error: { code: 'invalid_key', message: REJECTION } } });
    }
    return route.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/balance', (route) => route.fulfill({ json: { ok: false, code: 'unreachable', message: 'Synthetic: no balance.' } }));
  await signIn(page);
  await createStory(page, { title: 'Credential confusion' });
  await openSettings(page);
  await page.getByRole('tab', { name: 'Connection', exact: true }).click();
  await page.getByRole('combobox', { name: /^Provider/ }).first().selectOption('openrouter');

  const key = page.getByLabel(/^API key/);
  await expect(key).toHaveAttribute('name', 'sillynexus-provider-api-key');
  await expect(key).toHaveAttribute('autocomplete', 'new-password');
  await expect(key).toHaveAttribute('type', 'password');

  await key.fill(FAKE_KEY);
  await page.getByRole('button', { name: 'Save OpenRouter key on server (permanent)', exact: true }).click();
  const replace = page.getByRole('button', { name: 'Replace saved OpenRouter key on server', exact: true });
  await expect(replace).toBeVisible();
  await expect(key).toHaveValue('');
  await expect(key).toHaveAttribute('placeholder', 'Using the saved server key');

  await key.fill(PASSPHRASE);
  await expect(page.getByText('A temporary key typed here is used instead of the saved one.')).toBeVisible();
  await replace.click();
  await expect(page.getByText(REJECTION)).toBeVisible();
  await expect(replace).toBeVisible();
  await expect(page.getByText(/^The previous OpenRouter key was replaced/)).toHaveCount(0);
  expect(keyCalls.map((c) => c.method)).toEqual(['PUT', 'PUT']);
  expect(keyCalls.filter((c) => c.method === 'DELETE')).toEqual([]);

  await page.getByRole('button', { name: 'Clear temporary key and use the saved one', exact: true }).click();
  await expect(key).toHaveValue('');
  await expect(page.getByText('A temporary key typed here is used instead of the saved one.')).toHaveCount(0);
  await expect(key).toHaveAttribute('placeholder', 'Using the saved server key');
  await expect(page.getByText(/It has not been checked with OpenRouter\./)).toBeVisible();

  // Neither secret is stored by the browser or echoed back into the page.
  const stored = JSON.stringify(await page.evaluate(() => ({ ...localStorage, ...sessionStorage })));
  expect(stored).not.toContain(FAKE_KEY);
  expect(stored).not.toContain(PASSPHRASE);
  expect(await page.locator('body').innerText()).not.toContain(FAKE_KEY);
  expect(await page.locator('body').innerText()).not.toContain(PASSPHRASE);
});
