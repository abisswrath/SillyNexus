import { test, expect } from '@playwright/test';
import { signIn, createStory, openSettings, closeSettings } from './support.ts';

// Synthetic only: every /api route is mocked, so nothing reaches openrouter.ai.
const MGMT_1 = 'sk-or-v1-synthetic-management-one';
const MGMT_2 = 'sk-or-v1-synthetic-management-two';

for (const [name, viewport] of [['360', { width: 360, height: 800 }], ['1280', { width: 1280, height: 900 }]] as const) {
  test(`OpenRouter management key and account balance (${name}px)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const keyCalls: { method: string; body: string | null }[] = [];
    let creditCalls = 0;
    let mode: 'ok1' | 'ok2' | 'rejected' = 'ok1';
    await page.route((url) => url.pathname === '/api/server-key' && url.searchParams.get('provider') === 'openrouter-management', (route) => {
      keyCalls.push({ method: route.request().method(), body: route.request().postData() });
      return route.fulfill({ json: { ok: true } });
    });
    await page.route('**/api/openrouter-balance', (route) => {
      creditCalls++;
      if (mode === 'rejected') return route.fulfill({ status: 502, json: { ok: false, error: { code: 'credential_rejected', message: 'OpenRouter rejected the management key (401).' } } });
      const [credits, usage] = mode === 'ok1' ? [20, 12.5] : [20, 15];
      return route.fulfill({ json: { ok: true, totalCredits: credits, totalUsage: usage, remaining: credits - usage, checkedAt: Date.now() } });
    });
    await page.route('**/api/balance', (route) => route.fulfill({ json: { ok: false, code: 'unreachable', message: 'Synthetic: no balance.' } }));
    const sent: string[] = [];
    page.on('request', (r) => { if (r.url().includes('/api/')) sent.push(r.postData() ?? ''); });
    await signIn(page);
    await createStory(page, { title: `OR balance ${name}` });

    await openSettings(page);
    await page.getByRole('tab', { name: 'Connection', exact: true }).click();
    await page.getByRole('combobox', { name: /^Provider/ }).first().selectOption('openrouter');
    await expect(page.getByText('Save a management key to see the account balance.')).toBeVisible();
    expect(creditCalls).toBe(0);

    const field = page.getByLabel(/^Management key/);
    await field.fill(MGMT_1);
    await page.getByRole('button', { name: 'Save management key on server', exact: true }).click();
    await expect(page.getByText(/Saved on this computer\. It is used only to read the account balance\./)).toBeVisible();
    await expect(field).toHaveValue('');
    expect(keyCalls).toEqual([{ method: 'PUT', body: JSON.stringify({ apiKey: MGMT_1 }) }]);
    const section = page.locator('#or-balance-heading').locator('xpath=ancestor::section');
    await expect(section).toContainText('7.50');
    await expect(page.getByRole('button', { name: 'Refresh balance', exact: true })).toBeVisible();
    await expect(section).not.toContainText('NanoGPT');

    mode = 'ok2';
    await page.getByRole('button', { name: 'Refresh balance', exact: true }).click();
    await expect(section).toContainText('5.00');

    mode = 'rejected';
    await page.getByRole('button', { name: 'Refresh balance', exact: true }).click();
    await expect(section).toContainText(/rejected the management key/);
    await expect(section).toContainText('5.00');
    await expect(page.getByRole('button', { name: 'Refresh balance', exact: true })).toBeVisible();

    mode = 'ok1';
    await field.fill(MGMT_2);
    await page.getByRole('button', { name: 'Replace saved management key', exact: true }).click();
    await expect(page.getByText(/The previous management key was replaced\./)).toBeVisible();
    await expect(section).toContainText('7.50');
    expect(keyCalls[1]).toEqual({ method: 'PUT', body: JSON.stringify({ apiKey: MGMT_2 }) });

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await closeSettings(page);
    await expect(page.getByRole('banner').getByRole('button', { name: /OpenRouter account balance \(USD\)\. Remaining: \$7\.50/ })).toBeAttached();

    await openSettings(page);
    await page.getByRole('tab', { name: 'Connection', exact: true }).click();
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Remove saved management key', exact: true }).click();
    await expect(page.getByText('The saved management key was removed from the server.')).toBeVisible();
    await expect(page.getByText('Save a management key to see the account balance.')).toBeVisible();
    await expect(section).not.toContainText('7.50');
    expect(keyCalls.at(-1)).toEqual({ method: 'DELETE', body: null });

    // The management key is never sent to chat/catalogue routes, only to its own save route.
    const leaked = sent.filter((b) => b.includes(MGMT_1) || b.includes(MGMT_2));
    expect(leaked.length).toBe(2);
    expect(JSON.stringify(await page.evaluate(() => ({ ...localStorage })))).not.toContain('synthetic-management');
  });
}
