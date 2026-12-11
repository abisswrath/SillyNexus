import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { PASSWORD, PREMISE, APP, PROVIDER, connect, expectSaved, finishReply, openLibrary, openNewStory, requests, scanBrowser, scanServer, signIn, storyCard, syncNow, uniqueMarker } from './support.ts';

const EXTRA_PW = 'synthetic extra prompt password 2026';
const fixture = (page: Page, action: string) => page.request.post(`${PROVIDER}/__test/${action}`);
const card = (page: Page) => page.getByTestId('extra-prompt-card');
const systemText = (b: { messages: { role: string; content: unknown }[] }) =>
  b.messages.filter((m) => m.role === 'system').map((m) => JSON.stringify(m.content)).join('\n');

async function openCard(page: Page) {
  await openLibrary(page);
  const c = card(page);
  if (!(await c.evaluate((e) => (e as HTMLDetailsElement).open))) await c.locator('summary').click();
}

async function setUp(page: Page, text: string, pw = EXTRA_PW) {
  await card(page).getByRole('button', { name: /^Set up/ }).click();
  const d = page.getByRole('dialog', { name: 'Set up extra storyteller prompt' });
  await d.locator('textarea').fill(text);
  await d.getByLabel('Password', { exact: true }).fill(pw);
  await d.getByLabel('Confirm password', { exact: true }).fill(pw);
  await d.getByRole('button', { name: 'Encrypt and save', exact: true }).click();
  await expect(d).toHaveCount(0);
  await expect(card(page).getByText('Protected', { exact: false }).first()).toBeVisible();
}

async function fillStory(page: Page, title: string) {
  const f = await openNewStory(page);
  await f.getByLabel('Title', { exact: true }).fill(title);
  await f.getByLabel(/^Premise/).fill(PREMISE);
  await f.getByLabel('Story password', { exact: true }).check();
  await f.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await f.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
  return f;
}

for (const vp of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'phone', width: 390, height: 844 }]) {
  test(`extra prompt: setup, opt-in, wrong password, edit, remove (${vp.name})`, async ({ browser }, testInfo) => {
    test.setTimeout(180_000);
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, baseURL: APP, isMobile: vp.name === 'phone', hasTouch: vp.name === 'phone' });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const marker = uniqueMarker('EXTRA');
    const marker2 = uniqueMarker('EDIT');
    try {
      await fixture(page, 'reset');
      await signIn(page);
      await connect(page);
      await openCard(page);
      await expect(card(page)).toContainText('Not set');
      await card(page).scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(`${vp.name}-card-unset.png`), animations: 'disabled' });
      await card(page).getByRole('button', { name: /^Set up/ }).click();
      await page.screenshot({ path: testInfo.outputPath(`${vp.name}-setup-dialog.png`), animations: 'disabled' });
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await setUp(page, `Always mention ${marker}.`);
      await page.screenshot({ path: testInfo.outputPath(`${vp.name}-card-set.png`), animations: 'disabled' });

      // Wrong password: no story is created.
      const bad = await fillStory(page, `Extra wrong ${vp.name}`);
      await bad.getByLabel('Add my extra storyteller prompt').check();
      await page.screenshot({ path: testInfo.outputPath(`${vp.name}-create-option.png`), animations: 'disabled' });
      await bad.getByLabel('Extra prompt password').fill('not the right password');
      await bad.getByRole('button', { name: 'Create story', exact: true }).click();
      await expect(page.locator('.reader')).toHaveCount(0);
      await expect(storyCard(page, `Extra wrong ${vp.name}`)).toHaveCount(0);

      // Correct password: the model request carries the extra text.
      await bad.getByLabel('Extra prompt password').fill(EXTRA_PW);
      await bad.getByRole('button', { name: 'Create story', exact: true }).click();
      await expect(page.locator('.reader-title')).toHaveText(`Extra wrong ${vp.name}`);
      await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
      await finishReply(page);
      await expectSaved(page);
      const withExtra = await requests(page);
      expect(withExtra.some((b) => systemText(b as never).includes(marker))).toBe(true);

      // Opt-out story does not carry it.
      await fixture(page, 'reset');
      await openLibrary(page);
      const plain = await fillStory(page, `Plain ${vp.name}`);
      await plain.getByRole('button', { name: 'Create story', exact: true }).click();
      await expect(page.locator('.reader-title')).toHaveText(`Plain ${vp.name}`);
      await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
      await finishReply(page);
      expect((await requests(page)).some((b) => systemText(b as never).includes(marker))).toBe(false);
      await expectSaved(page);

      // Edit with a new text.
      await openCard(page);
      await card(page).getByRole('button', { name: /^Edit/ }).click();
      const ed = page.getByRole('dialog', { name: 'Edit extra storyteller prompt' });
      await ed.getByLabel('Password', { exact: true }).fill('wrong');
      await ed.getByRole('button', { name: 'Unlock', exact: true }).click();
      await expect(ed.getByRole('alert')).toBeVisible();
      await ed.getByLabel('Password', { exact: true }).fill(EXTRA_PW);
      await ed.getByRole('button', { name: 'Unlock', exact: true }).click();
      await expect(ed.locator('textarea')).toHaveValue(`Always mention ${marker}.`);
      await ed.locator('textarea').fill(`Now mention ${marker2}.`);
      await ed.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(ed).toHaveCount(0);

      // No plaintext on the server or in browser storage.
      await syncNow(page);
      await expect.poll(async () => (await scanServer(page, [])).files.some((f) => f.includes('extra-prompt')), { timeout: 30_000 }).toBe(true);
      await page.waitForTimeout(1500);
      expect((await scanServer(page, [marker, marker2, EXTRA_PW])).found).toEqual({});
      expect((await scanBrowser(page, [marker, marker2, EXTRA_PW])).hits).toEqual([]);
      const lib = await (await page.request.get('/api/library')).text();
      expect(lib).not.toContain('extra-prompt');

      // Remove.
      await card(page).getByRole('button', { name: /^Remove/ }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
      await expect(card(page)).toContainText('Not set');
      expect(errors).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
}

test('extra prompt syncs between two browsers and removal propagates', async ({ browser }) => {
  test.setTimeout(180_000);
  const a = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: APP });
  const b = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL: APP });
  const pa = await a.newPage();
  const pb = await b.newPage();
  try {
    await fixture(pa, 'reset');
    await signIn(pa);
    await connect(pa);
    await openCard(pa);
    await setUp(pa, `Synthetic ${uniqueMarker('SYNC')}`);
    await signIn(pb);
    await openCard(pb);
    await expect.poll(async () => { await syncNow(pb); return card(pb).innerText(); }, { timeout: 30_000 }).toContain('Protected');
    await card(pa).getByRole('button', { name: /^Remove/ }).click();
    await pa.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(card(pa)).toContainText('Not set');
    await expect.poll(async () => { await syncNow(pb); return card(pb).innerText(); }, { timeout: 30_000 }).toContain('Not set');
  } finally {
    await a.close();
    await b.close();
  }
});
