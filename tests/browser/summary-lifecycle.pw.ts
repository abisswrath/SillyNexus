import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { ChatBody } from '../../src/core/types.ts';
import { signIn, connect, openLibrary, createStory, lockStory, finishReveal, finishReply, requests, PROVIDER, PREMISE } from './support.ts';

const fixture = (page: Page, action: string) => page.request.post(`${PROVIDER}/__test/${action}`);
const isSummary = (r: ChatBody) => !!r.messages[0]?.content?.includes('Turns to summarize:');
const summaryCalls = async (page: Page) => (await requests(page)).filter(isSummary);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function openMemory(page: Page) {
  await page.getByRole('button', { name: 'Quick commands', exact: true }).click();
  await page.getByRole('button', { name: 'Chapters and memory', exact: true }).click();
  await expect(page.getByLabel('Turns per chapter')).toBeVisible();
}
async function configure(page: Page) {
  await openMemory(page);
  await page.getByLabel('Turns per chapter').fill('5');
  await page.getByLabel('Turns per chapter').blur();
  await expect(page.getByLabel('Turns per chapter')).toHaveValue('5');
  await page.getByRole('radio', { name: /High compression/ }).check();
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('Turns per chapter')).toHaveCount(0);
}
async function send(page: Page, text: string) {
  await expect(page.locator('#draft')).toBeEditable();
  await page.locator('#draft').fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await finishReply(page);
}
/** 30 turns at 5 per chapter and High compression leave two chapters ready, so a manual batch has two steps. */
async function play(page: Page, marker: string) {
  await configure(page);
  await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
  await finishReveal(page);
  for (let k = 2; k <= 30; k++) await send(page, `Scene ${k} ${marker}`);
}
async function createLab(page: Page, title: string) {
  await openLibrary(page);
  await expect(async () => {
    await page.getByTestId('lab-title').fill(title);
    await page.getByTestId('lab-premise').fill(PREMISE);
    await expect(page.getByTestId('lab-create')).toBeEnabled({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await page.getByTestId('lab-create').click();
  await expect(page.locator('.reader-title')).toHaveText(title, { timeout: 20_000 });
  await expect(page.locator('.lab-badge')).toBeVisible();
}
async function startHeldBatch(page: Page) {
  await fixture(page, 'summary-gate');
  await openMemory(page);
  await page.getByRole('button', { name: /Package .*now/ }).click();
  await expect.poll(async () => (await summaryCalls(page)).length).toBe(1);
  await page.keyboard.press('Escape');
}
async function expectNoLaterRequests(page: Page, marker: string) {
  await fixture(page, 'summary-release');
  await sleep(2500);
  const calls = await summaryCalls(page);
  expect(calls).toHaveLength(1);
  expect(calls.slice(1).some((c) => JSON.stringify(c).includes(marker))).toBe(false);
}
const labStories = async (page: Page) => (await (await page.request.get('/api/lab')).json()).stories as { id: string; title: string }[];
const labStory = async (page: Page, title: string) => {
  const id = (await labStories(page)).find((s) => s.title === title)!.id;
  return await (await page.request.get(`/api/lab/${id}`)).text();
};

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['phone-360', { width: 360, height: 800 }],
] as const) {
  test.describe(`summary lifecycle (${name})`, () => {
    test.beforeEach(async ({ page }) => {
      test.setTimeout(420_000);
      await page.setViewportSize(viewport);
      await signIn(page);
      await connect(page);
      await fixture(page, 'reset');
    });

    test(`lab A to lab B isolates the batch; a new batch then succeeds (${name})`, async ({ page }) => {
      const marker = `MARKA${name.replace(/\W/g, '').toUpperCase()}`;
      const a = `Lab A ${name}`;
      const b = `Lab B ${name}`;
      await createLab(page, a);
      await play(page, marker);
      await startHeldBatch(page);
      await createLab(page, b);
      const before = await labStory(page, b);
      await expectNoLaterRequests(page, marker);
      expect(await labStory(page, b)).toBe(before);
      expect(await labStory(page, b)).not.toContain(marker);
      await expect(page.getByRole('status').filter({ hasText: /Packaging chapter/ })).toHaveCount(0);

      await openLibrary(page);
      await page.getByTestId('lab-card').filter({ hasText: a }).getByRole('button', { name: 'Open', exact: true }).click();
      await expect(page.locator('.reader-title')).toHaveText(a);
      await openMemory(page);
      await page.getByRole('button', { name: /Package .*now/ }).click();
      await expect(page.getByText(/2 chapters packaged/)).toBeVisible({ timeout: 60_000 });
    });

    test(`protected A to lab B isolates the batch (${name})`, async ({ page }) => {
      const marker = `MARKP${name.replace(/\W/g, '').toUpperCase()}`;
      const b = `Lab B protected ${name}`;
      await createStory(page, { title: `Synthetic protected ${name}` });
      await play(page, marker);
      await startHeldBatch(page);
      await createLab(page, b);
      const before = await labStory(page, b);
      await expectNoLaterRequests(page, marker);
      expect(await labStory(page, b)).toBe(before);
    });

    test(`lock stops later requests (${name})`, async ({ page }) => {
      const marker = `MARKL${name.replace(/\W/g, '').toUpperCase()}`;
      const title = `Synthetic lock ${name}`;
      await createStory(page, { title });
      await play(page, marker);
      await startHeldBatch(page);
      await lockStory(page, title);
      await expectNoLaterRequests(page, marker);
    });

    test(`sign-out stops later requests (${name})`, async ({ page }) => {
      const marker = `MARKS${name.replace(/\W/g, '').toUpperCase()}`;
      await createLab(page, `Lab sign-out ${name}`);
      await play(page, marker);
      await startHeldBatch(page);
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await page.getByRole('tab', { name: 'Connection', exact: true }).click();
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      await expect(page.getByLabel('Passphrase')).toBeVisible();
      await expectNoLaterRequests(page, marker);
    });

    test(`closing only the memory panel keeps the same-story batch running (${name})`, async ({ page }) => {
      const marker = `MARKC${name.replace(/\W/g, '').toUpperCase()}`;
      await createLab(page, `Lab panel ${name}`);
      await play(page, marker);
      await startHeldBatch(page);
      await fixture(page, 'summary-release');
      await expect.poll(async () => (await summaryCalls(page)).length, { timeout: 30_000 }).toBe(2);
    });
  });
}
