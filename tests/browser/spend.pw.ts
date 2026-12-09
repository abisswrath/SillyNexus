import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { setup, signIn, connect, createStory, finishReveal, finishReply, reloadAndUnlock, openSettings, closeSettings, PROVIDER } from './support.ts';

const fixture = (page: Page, action: string) => page.request.post(`${PROVIDER}/__test/${action}`);
const cell = (page: Page, cls: string) => page.locator(`.reader .meter .${cls} .m-v`);
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const nums = (text: string) => (text.match(/[\d,]+(?:\.\d+)?/g) ?? []).map((n) => Number(n.replace(/,/g, '')));
// Desktop has separate cells; the phone combines two independently labelled USD amounts.
const figures = async (page: Page) => {
  const combo = page.locator('.reader .meter .m-combo .m-v');
  if (await combo.isVisible()) {
    const [session, total] = nums((await combo.textContent()) ?? '');
    return { session: session ?? NaN, total: total ?? NaN };
  }
  return { session: nums((await cell(page, 'm-session').textContent()) ?? '')[0] ?? NaN, total: nums((await cell(page, 'm-total').textContent()) ?? '')[0] ?? NaN };
};
const costNumber = async (page: Page, cls: string) => (await figures(page))[cls === 'm-total' ? 'total' : 'session'];
const chatCount = async (page: Page) => ((await (await page.request.get(`${PROVIDER}/__test/requests`)).json()) as unknown[]).length;
const expectExact = async (page: Page, n?: number) => {
  const count = n ?? (await chatCount(page));
  const f = await figures(page);
  expect(f.total).toBe(count / 10_000); // The fixture bills $0.0001 per request.
  expect(f.session).toBe(count / 10_000);
};

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`USD spend: header, messages, rewind, summary, reload, unknown (${name})`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await fixture(page, 'reset');
    const { title } = await setup(page, `spend-${name}`);
    await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
    await finishReveal(page);

    // Both header layouts show the provider's USD without a conversion.
    const phone = viewport.width < 600;
    if (phone) {
      await expect(page.locator('.reader .meter .m-combo')).toContainText(/\$\d+\.\d+ · \$\d+\.\d+/);
      await expect(page.locator('.reader .meter .m-combo')).toContainText('session');
      await expect(page.locator('.reader .meter .m-combo')).toContainText('total');
      const w = await page.locator('.reader .reader-title').evaluate((e) => e.getBoundingClientRect().width);
      expect(w).toBeGreaterThanOrEqual(90);
      const barH = await page.locator('.reader .reader-bar').evaluate((e) => e.getBoundingClientRect().height);
      expect(barH).toBeLessThanOrEqual(72);
      // The cost strip must not cost the header its comfortable touch targets.
      for (const sel of ['.library-back', '.lock-open', '.models-open', '.settings-open']) {
        const h = await page.locator(`.reader .reader-bar ${sel}`).evaluate((e) => e.getBoundingClientRect().height);
        expect(h, sel).toBeGreaterThanOrEqual(44);
      }
      for (const n of ['Settings', 'Open stories']) await expect(page.getByRole('button', { name: new RegExp(n) }).first()).toBeVisible();
    } else {
      await expect(cell(page, 'm-last')).toContainText('$');
      await expect(cell(page, 'm-session')).toContainText('$');
      await expect(cell(page, 'm-total')).toContainText('$');
    }
    await expect(page.locator('.reader .meter')).not.toContainText(/\bSA\b/);
    const first = await costNumber(page, 'm-total');
    expect(first).toBeGreaterThan(0);
    expect(await costNumber(page, 'm-session')).toBe(first);
    await expectExact(page);
    await expect(page.locator('.turn-stats .stat', { hasText: 'cost' }).first()).toContainText('$');
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`${name}-header.png`), animations: 'disabled' });

    // Second turn, then a retry: the discarded version still counts toward the total.
    await page.locator('#draft').fill('Next scene');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await finishReply(page);
    const second = await costNumber(page, 'm-total');
    expect(second).toBeGreaterThan(first);
    await page.getByTitle('Generate another version of this reply').click();
    await finishReply(page);
    const afterRetry = await costNumber(page, 'm-total');
    expect(afterRetry).toBeGreaterThan(second);
    await expectExact(page);

    // Every message carries its own dollar figure.
    const costs = await page.locator('.turn-stats').allTextContents();
    expect(costs.length).toBeGreaterThan(0);
    for (const c of costs) expect(c).toContain('$');
    await page.locator('.turn').last().scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`${name}-message-stats.png`), animations: 'disabled' });

    // Inspector: spending breakdown.
    await page.locator('.reader .meter').click();
    const insp = page.getByRole('region', { name: 'Spending' });
    await expect(insp).toContainText('US dollars');
    await expect(insp).toContainText('Narration');
    await expect(insp).toContainText('Story total');
    await insp.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`${name}-inspector.png`), animations: 'disabled' });
    await page.keyboard.press('Escape');
    if (await page.getByRole('dialog', { name: 'Request inspector' }).count()) {
      await page.getByRole('button', { name: /^Close/ }).first().click();
    }

    // Erasing the reply keeps the input and never refunds a billed request.
    const beforeRewind = await costNumber(page, 'm-total');
    await page.locator('.turn').last().locator('.prose').click();
    const turnsBefore = await page.locator('.turn:not(.pending-turn)').count();
    page.once('dialog', (d) => d.accept());
    const erase = page.getByRole('button', { name: 'Erase last message', exact: true });
    await expect(erase).toBeVisible();
    await erase.click();
    await expect(page.locator('.turn:not(.pending-turn)')).toHaveCount(turnsBefore);
    await expect(page.locator('.turn').last().locator('.reply-deleted')).toBeVisible();
    await expect(page.locator('.turn').last().locator('.you')).toHaveText('Next scene');
    expect(await costNumber(page, 'm-total')).toBe(beforeRewind);
    await expectExact(page);

    // Chapter summary spending is covered in chapters.pw.ts.
    // Reload and unlock: the total persists, the session restarts.
    const persisted = await costNumber(page, 'm-total');
    await reloadAndUnlock(page, title);
    await expect(page.locator('.turn').last().locator('.you')).toHaveText('Next scene');
    await expect(page.locator('.turn').last().locator('.reply-deleted')).toBeVisible();
    expect((await figures(page)).total).toBeCloseTo(persisted, 5);
    expect((await figures(page)).session).toBe(0);

    // A reply without a reported currency is unknown, and the total becomes a lower bound.
    await fixture(page, 'omit-currency');
    await connect(page);
    await page.locator('#draft').fill('Unpriced scene');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await finishReply(page);
    if (!phone) await expect(cell(page, 'm-last')).toHaveText('—');
    await expect(page.locator('.reader .meter')).toContainText('≥');
    expect(await noOverflow(page)).toBe(true);
    await page.locator('.reader .meter').click();
    await expect(page.getByRole('region', { name: 'Spending' })).toContainText('without');
    await page.screenshot({ path: testInfo.outputPath(`${name}-inspector-unknown.png`), animations: 'disabled' });
  });

  test(`USD catalogue prices, filters and account balance (${name})`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await fixture(page, 'reset');
    await setup(page, `spend-price-${name}`);
    await page.route('**/api/balance', (route) => route.fulfill({ json: { ok: true, usd: 12.5, usdSpendable: 10, usdPending: 0.25, nano: null, subscription: null } }));
    await page.route(/nano-gpt\.com/, (route) => route.abort());
    await openSettings(page);
    await page.getByRole('button', { name: /Browse models, prices/ }).click();
    const list = page.getByRole('list', { name: 'Models', exact: true });
    await expect(list.getByRole('article', { name: 'Synthetic affordable storyteller' })).toContainText('$0.10/M');
    await page.getByRole('button', { name: 'Input ≤ $0.50/M' }).click();
    await expect(list.getByRole('article')).toHaveCount(2);
    await page.getByRole('button', { name: /^Filters/ }).click();
    const filters = page.getByRole('complementary', { name: 'Model filters' });
    await expect(filters.getByLabel('Max input USD/M')).toHaveValue('0.50');
    await filters.getByLabel('Max input USD/M').fill('0.10');
    await expect(list.getByRole('article')).toHaveCount(2);
    await filters.getByLabel('Max output USD/M').fill('0.04');
    await expect(list.getByRole('article')).toHaveCount(1);
    await expect(list).toContainText('Synthetic visual selector');
    await filters.getByRole('button', { name: 'Done' }).click();
    await expect(page.locator('.mp')).not.toContainText(/\bSA\b/);
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`${name}-model-prices.png`), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: 'Connection', exact: true }).click();
    await page.getByLabel(/^Endpoint URL/).fill('https://api.nano-gpt.com/api/v1');
    await page.getByLabel(/^API key/).fill('synthetic-browser-key');
    await page.getByRole('button', { name: /^(Check|Refresh) balance$/ }).click();
    const card = page.getByRole('region', { name: 'NanoGPT balance' });
    await expect(card).toContainText('$12.50');
    await expect(card).toContainText('$10.00');
    await expect(card).toContainText('$0.25');
    await page.screenshot({ path: testInfo.outputPath(`${name}-balance.png`), animations: 'disabled' });
    await closeSettings(page).catch(() => undefined);
  });

  test(`NanoGPT balance always at the top (${name})`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await fixture(page, 'reset');
    const balanceCalls = async () => ((await (await page.request.get(`${PROVIDER}/__test/balance-calls`)).json()) as { calls: number }).calls;
    const inside = async (sel: string) => {
      const [box, meter] = await Promise.all([page.locator(sel).boundingBox(), page.locator(sel).locator('xpath=ancestor::button[1]').boundingBox()]);
      expect(box, sel).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(meter!.x - 0.5);
      expect(box!.x + box!.width).toBeLessThanOrEqual(meter!.x + meter!.width + 0.5);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    };
    // The balance belongs to the NanoGPT connection, so the app is set to NanoGPT. Every proxy call that names a
    // NanoGPT base URL is rewritten to the synthetic provider, and the server reads the balance from it too: nothing reaches NanoGPT.
    await page.route(/\/api\/(generate|models|providers)(\?|$)/, async (route) => {
      const raw = route.request().postData();
      const body = raw ? (JSON.parse(raw) as { baseUrl?: unknown; body?: object }) : null;
      const isObj = (v: unknown): v is object => typeof v === 'object' && v !== null;
      if (body && typeof body.baseUrl === 'string' && body.baseUrl.includes('nano-gpt.com')) {
        return route.continue({ postData: JSON.stringify({ ...body, baseUrl: `${PROVIDER}/v1`, ...(isObj(body.body) ? { body: { ...body.body, provider: undefined } } : {}) }) });
      }
      return route.continue();
    });
    await page.route(/nano-gpt\.com/, (route) => route.abort());
    await signIn(page);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Connection', exact: true }).or(page.getByLabel(/^Endpoint URL/)).first()).toBeVisible();
    if (await page.getByRole('tab', { name: 'Connection', exact: true }).count()) await page.getByRole('tab', { name: 'Connection', exact: true }).click();
    await page.getByLabel(/^Endpoint URL/).fill('https://api.nano-gpt.com/api/v1');
    await page.getByLabel(/^API key/).fill('synthetic-browser-key');
    await page.getByRole('button', { name: /^Close (Connection|Story settings)$/ }).click();

    // The library shows it before any story is open.
    const pill = page.locator('.bar .bar-balance');
    await expect(pill).toContainText('$12.50');
    expect((await pill.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await noOverflow(page)).toBe(true);
    await page.mouse.move(0, viewport.height - 1);
    await page.screenshot({ path: testInfo.outputPath(`${name}-balance-library.png`), animations: 'disabled' });
    // Hovering keeps the figures readable (the generic light button hover must not apply).
    await pill.hover();
    expect(await pill.evaluate((e) => {
      const style = getComputedStyle(e);
      const swatch = document.createElement('span');
      swatch.style.backgroundColor = style.getPropertyValue('--ink3').trim();
      return style.backgroundColor === swatch.style.backgroundColor;
    })).toBe(true);

    await createStory(page, { title: `Rain at the observatory balance-${name}` });
    const bal = page.getByTestId('balance-cell');
    await expect(bal).toContainText('$12.50');
    await expect(bal).not.toContainText(/\bSA\b/);

    // A reply spends: the balance is read again a moment later, once (twice if the image picker settles late), with no polling.
    await page.request.post(`${PROVIDER}/__test/balance`, { data: '12.34' });
    const before = await balanceCalls();
    await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
    await finishReveal(page);
    await expect(bal).toContainText('$12.34', { timeout: 15_000 });
    await page.waitForTimeout(4_000);
    const checks = (await balanceCalls()) - before;
    expect(checks).toBeGreaterThanOrEqual(1);
    expect(checks).toBeLessThanOrEqual(2);

    await inside('[data-testid="balance-cell"]');
    if (viewport.width < 600) {
      await inside('.reader .meter .m-combo');
      const w = await page.locator('.reader .reader-title').evaluate((e) => e.getBoundingClientRect().width);
      expect(w).toBeGreaterThanOrEqual(90);
      const barH = await page.locator('.reader .reader-bar').evaluate((e) => e.getBoundingClientRect().height);
      expect(barH).toBeLessThanOrEqual(72);
      for (const sel of ['.library-back', '.lock-open', '.models-open', '.settings-open']) {
        const h = await page.locator(`.reader .reader-bar ${sel}`).evaluate((e) => e.getBoundingClientRect().height);
        expect(h, sel).toBeGreaterThanOrEqual(44);
      }
    } else {
      await inside('.reader .meter .m-total');
    }
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`${name}-balance-header.png`), animations: 'disabled' });
  });
}
