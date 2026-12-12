import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { PASSWORD, PREMISE, APP, PROVIDER, closeSettings, connect, expectSaved, finishReply, openLibrary, openNewStory, openSettings, reloadAndUnlock, requests, scanBrowser, scanServer, signIn, syncNow, uniqueMarker } from './support.ts';

const SHOTS = 'test-results/app-policy';
const EXTRA_PW = 'synthetic policy password 2026';
const fixture = (page: Page, action: string) => page.request.post(`${PROVIDER}/__test/${action}`);
const card = (page: Page) => page.getByTestId('app-policy-card');

async function openCard(page: Page) {
  await openLibrary(page);
  const c = card(page);
  if (!(await c.evaluate((e) => (e as HTMLDetailsElement).open))) await c.locator('summary').click();
}

async function setUp(page: Page, text: string, pw = EXTRA_PW) {
  await card(page).getByRole('button', { name: /^Set up/ }).click();
  const d = page.getByRole('dialog', { name: 'Set up app global policy' });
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

/** The system messages of the latest narration request; the media picker's own requests must never carry the policy. */
async function lastSystem(page: Page) {
  const systems = (await requests(page)).map((b) => b.messages.filter((m) => m.role === 'system').map((m) => String(m.content)));
  const narration = (s: string[]) => s.some((x) => x.includes('DO NOT BREAK CHARACTER.'));
  for (const s of systems.filter((x) => !narration(x))) expect(s.join()).not.toMatch(/Always mention|Now mention/);
  return systems.filter(narration).at(-1)!;
}
async function openPolicySection(page: Page) {
  await openSettings(page);
  const section = page.getByTestId('story-policy');
  if (!(await section.evaluate((e) => (e as HTMLDetailsElement).open))) await section.locator('summary').first().click();
  return section;
}
async function act(page: Page, text: string) {
  await page.locator('#draft').fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await finishReply(page);
  await expectSaved(page);
}

for (const vp of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'phone', width: 390, height: 844 }]) {
  test(`app global policy: new story, existing story, edit, lock, detach (${vp.name})`, async ({ browser }) => {
    test.setTimeout(240_000);
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, baseURL: APP, isMobile: vp.name === 'phone', hasTouch: vp.name === 'phone' });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const marker = uniqueMarker('POLICY'), marker2 = uniqueMarker('EDIT');
    const text = `## Policy {{title}}\nAlways mention ${marker}.`, text2 = `Now mention ${marker2}.`;
    const shot = (name: string) => page.screenshot({ path: `${SHOTS}/${vp.name}-${name}.png`, animations: 'disabled' });
    try {
      await fixture(page, 'reset');
      await signIn(page);
      await connect(page);
      await openCard(page);
      await expect(card(page)).toContainText('Not set');

      // Too long: refused with the count, nothing cut.
      await card(page).getByRole('button', { name: /^Set up/ }).click();
      const setup = page.getByRole('dialog', { name: 'Set up app global policy' });
      await setup.locator('textarea').fill('x'.repeat(20_001));
      await expect(setup.getByRole('alert')).toContainText('20,001 of 20,000');
      await setup.getByLabel('Password', { exact: true }).fill(EXTRA_PW);
      await setup.getByLabel('Confirm password', { exact: true }).fill(EXTRA_PW);
      await expect(setup.getByRole('button', { name: 'Encrypt and save', exact: true })).toBeDisabled();
      await setup.getByRole('button', { name: 'Cancel', exact: true }).click();
      await setUp(page, text);
      await shot('card');

      // New story with the policy: it was just unlocked, so no password is asked. It ends the system message, unrendered.
      const withIt = `With policy ${vp.name}`, without = `Existing ${vp.name}`;
      const f = await fillStory(page, withIt);
      await f.getByLabel('Attach my app global policy').check();
      await expect(f.getByLabel('Policy password')).toHaveCount(0);
      await f.getByRole('button', { name: 'Create story', exact: true }).click();
      await expect(page.locator('.reader-title')).toHaveText(withIt);
      await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
      await finishReply(page);
      await expectSaved(page);
      const first = await lastSystem(page);
      expect(first).toHaveLength(1);
      expect(first[0]!.endsWith(`\n\n${text}`)).toBe(true);

      // A story without it sends nothing of it; then it is attached to that existing story.
      await openLibrary(page);
      const plain = await fillStory(page, without);
      await plain.getByRole('button', { name: 'Create story', exact: true }).click();
      await expect(page.locator('.reader-title')).toHaveText(without);
      await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
      await finishReply(page);
      await expectSaved(page);
      expect((await lastSystem(page))[0]).not.toContain(marker);
      let section = await openPolicySection(page);
      await expect(section).toContainText('Not attached');
      await section.getByRole('button', { name: 'Attach to this story' }).click();
      await expect(section).toContainText('This story sends your policy');
      await section.scrollIntoViewIfNeeded();
      await shot('attached');
      // The inspector shows a placeholder.
      await page.getByRole('button', { name: /^Next context/ }).click();
      await expect(page.getByText(/app_global_policy: \d+ characters, hidden/).first()).toBeAttached();
      expect(await page.locator('body').innerHTML()).not.toContain(marker);
      await shot('inspector');
      await page.getByRole('dialog').getByRole('button', { name: /^Close/ }).first().click();
      await act(page, 'I light the lamp.');
      expect((await lastSystem(page))[0]!.endsWith(`\n\n${text}`)).toBe(true);

      // Editing it reaches the open story without touching it.
      await openCard(page);
      await card(page).getByRole('button', { name: /^Edit/ }).click();
      const ed = page.getByRole('dialog', { name: 'Edit app global policy' });
      await ed.getByLabel('Password', { exact: true }).fill('wrong');
      await ed.getByRole('button', { name: 'Unlock', exact: true }).click();
      await expect(ed.getByRole('alert')).toBeVisible();
      await ed.getByLabel('Password', { exact: true }).fill(EXTRA_PW);
      await ed.getByRole('button', { name: 'Unlock', exact: true }).click();
      await expect(ed.locator('textarea')).toHaveValue(text);
      await ed.locator('textarea').fill(text2);
      await ed.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(ed).toHaveCount(0);
      await page.getByRole('dialog').getByRole('button', { name: /^Close/ }).first().click();
      await expectSaved(page);
      await act(page, 'I open the door.');
      const edited = (await lastSystem(page))[0]!;
      expect(edited.endsWith(`\n\n${text2}`)).toBe(true);
      expect(edited).not.toContain(marker);

      // After a reload the policy is locked: the other story still plays with its copy and offers the update.
      await reloadAndUnlock(page, withIt);
      await act(page, 'I look around.');
      expect((await lastSystem(page))[0]!.endsWith(`\n\n${text}`)).toBe(true);
      section = await openPolicySection(page);
      await expect(section).toContainText('update available');
      await section.getByLabel('Policy password').fill('not the right password');
      await section.getByRole('button', { name: 'Update to the latest version' }).click();
      await expect(section.getByRole('alert')).toBeVisible();
      await shot('update-wrong-password');
      await section.getByLabel('Policy password').fill(EXTRA_PW);
      await section.getByRole('button', { name: 'Update to the latest version' }).click();
      await expect(section).not.toContainText('update available');
      await closeSettings(page);
      await act(page, 'I sit down.');
      expect((await lastSystem(page))[0]!.endsWith(`\n\n${text2}`)).toBe(true);

      // Detach.
      section = await openPolicySection(page);
      await section.getByRole('button', { name: 'Detach from this story' }).click();
      await expect(section).toContainText('Not attached');
      await closeSettings(page);
      await act(page, 'I stand up.');
      expect((await lastSystem(page))[0]).not.toContain(marker2);

      // No plaintext on the server or in browser storage.
      await syncNow(page);
      await expect.poll(async () => (await scanServer(page, [])).files.some((x) => x.includes('extra-prompt')), { timeout: 30_000 }).toBe(true);
      await page.waitForTimeout(1500);
      expect((await scanServer(page, [marker, marker2, EXTRA_PW])).found).toEqual({});
      expect((await scanBrowser(page, [marker, marker2, EXTRA_PW])).hits).toEqual([]);

      await openCard(page);
      await card(page).getByRole('button', { name: /^Remove/ }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
      await expect(card(page)).toContainText('Not set');
      expect(errors).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
}

test('app global policy: Master Vault, Create Storyline, unencrypted story and an old copy of the text', async ({ browser }) => {
  test.setTimeout(180_000);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: APP });
  const page = await ctx.newPage();
  const marker = uniqueMarker('CREATOR'), text = `Policy ${marker}.`, VAULT_PW = 'bruma-cobre-lince-vapor';
  try {
    await fixture(page, 'reset');
    await signIn(page);
    await connect(page);
    await openLibrary(page);
    await page.getByRole('button', { name: 'Set up Master Vault…' }).click();
    const vault = page.getByRole('dialog', { name: 'Set up Master Vault' });
    await vault.getByLabel('Password', { exact: true }).fill(VAULT_PW);
    await vault.getByLabel('Confirm password', { exact: true }).fill(VAULT_PW);
    await vault.getByRole('button', { name: 'Create & unlock Master Vault' }).click();
    await expect(page.getByText('Master Vault unlocked')).toBeVisible({ timeout: 25_000 });
    await openCard(page);
    await setUp(page, text);
    await page.waitForTimeout(1500);

    // After a reload, unlocking the Master Vault is enough: the policy password is not asked.
    await page.reload();
    await page.getByRole('button', { name: /^Unlock Master Vault/ }).first().click();
    const unlock = page.getByRole('dialog');
    await unlock.locator('input[type="password"]').first().fill(VAULT_PW);
    await unlock.getByRole('button', { name: /^Unlock/ }).last().click();
    await expect(page.getByText('Master Vault unlocked')).toBeVisible({ timeout: 25_000 });

    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Create Storyline' }).click();
    await page.getByLabel('Storyline Title *').fill('Policy from the creator');
    await page.getByPlaceholder(/Describe where \{\{user\}\} begins/).fill(PREMISE);
    await page.locator('.iz-row-head').filter({ hasText: 'Advanced Mode' }).locator('.switch').click();
    await page.getByPlaceholder(/Write atmospheric prose/).fill('An older copy of my text.');
    await page.getByRole('tab', { name: 'Save', exact: true }).click();
    await page.getByLabel('Attach my app global policy').check();
    await expect(page.getByLabel('Policy password')).toHaveCount(0);
    await page.getByLabel(/^No password/).check();
    await expect(page.getByTestId('policy-option')).toContainText('stored readable');
    await page.screenshot({ path: `${SHOTS}/creator-save.png`, fullPage: true, animations: 'disabled' });
    await page.getByRole('button', { name: /Save & Play Storyline/ }).first().click();
    await expect(page.getByRole('heading', { name: 'Policy from the creator' }).first()).toBeVisible({ timeout: 25_000 });

    const section = await openPolicySection(page);
    await expect(section).toContainText('stored readable');
    await expect(section).toContainText('characters after the standard text');
    await section.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/old-copy.png`, animations: 'disabled' });
    await section.getByRole('button', { name: 'Remove that text' }).click();
    await expect(section).not.toContainText('characters after the standard text');
    await closeSettings(page);
    await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
    await finishReply(page);
    const sent = (await lastSystem(page))[0]!;
    expect(sent.endsWith(`\n\n${text}`)).toBe(true);
    expect(sent).not.toContain('An older copy of my text.');
    // The policy and the Master Vault are account-wide; later specs start without them.
    await openCard(page);
    await card(page).getByRole('button', { name: /^Remove/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
    await page.getByRole('button', { name: 'Disable…' }).click();
    await page.getByRole('dialog', { name: 'Disable Master Vault?' }).getByRole('button', { name: 'Disable Master Vault' }).click();
    await syncNow(page);
    await page.waitForTimeout(1000);
  } finally {
    await ctx.close();
  }
});

test('app global policy syncs between two browsers and removal propagates', async ({ browser }) => {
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
