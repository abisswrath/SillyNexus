import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { signIn, connect, openLibrary, finishReply, requests, scanServer, APP, PROVIDER, PREMISE, createStory, openSettings, lockStory, unlockStory, storyCard, expectSaved } from './support.ts';

const pkg = readFileSync(join('public', 'story-authoring', 'example-package.zip'));

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['mobile', { width: 390, height: 844 }],
] as const) {
  test(`${name}: test lab plays, logs, reopens without a password and stays apart from protected stories`, async ({ browser }, testInfo) => {
    testInfo.setTimeout(180_000);
    const context = await browser.newContext({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', baseURL: APP });
    const page = await context.newPage();
    const errors: string[] = [];
    const destinations = new Set<string>();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (r) => { if (r.url().startsWith('http')) destinations.add(new URL(r.url()).hostname); });
    try {
      await signIn(page);
      await connect(page);
      await page.request.post(`${PROVIDER}/__test/reset`);
      await openLibrary(page).catch(() => undefined);

      const lab = page.getByTestId('lab-section');
      await expect(lab).toBeVisible();
      await expect(page.getByTestId('lab-privacy')).toBeVisible();
      const title = `Lab rain ${name}`;
      await page.getByTestId('lab-title').fill(title);
      await page.getByTestId('lab-premise').fill(PREMISE);
      await page.screenshot({ path: testInfo.outputPath(`${name}-lab-section.png`), animations: 'disabled' });
      await page.getByTestId('lab-create').click();
      await expect(page.locator('.reader-title')).toHaveText(title, { timeout: 20_000 });
      await expect(page.locator('.lab-badge')).toBeVisible();

      await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
      await finishReply(page);
      await expect(page.locator('.turn:not(.pending-turn) .prose').first()).toContainText('observatory');
      expect((await requests(page)).length).toBeGreaterThan(0);
      await page.screenshot({ path: testInfo.outputPath(`${name}-lab-reader.png`), animations: 'disabled' });

      // Reload: the lab story reopens with no password.
      await expect(page.locator('.save-indicator')).toHaveClass(/\bsaved\b/, { timeout: 20_000 });
      await page.reload();
      await openLibrary(page).catch(() => undefined);
      await expect(page.getByTestId('lab-card').filter({ hasText: title })).toContainText('1 turn');
      await page.getByTestId('lab-card').filter({ hasText: title }).getByRole('button', { name: 'Open', exact: true }).click();
      await expect(page.locator('.reader-title')).toHaveText(title);
      await expect(page.locator('.turn:not(.pending-turn) .prose').first()).toContainText('observatory');

      // Transcript and log are complete and readable.
      const id = (await (await page.request.get('/api/lab')).json()).stories.find((s: { title: string }) => s.title === title).id as string;
      const transcript = await (await page.request.get(`/api/lab/${id}/transcript`)).text();
      expect(transcript).toContain('observatory');
      const logText = await (await page.request.get(`/api/lab/${id}/log`)).text();
      const events = logText.trim().split('\n').map((l) => (JSON.parse(l) as { event: { type: string } }).event);
      expect(events.some((e) => e.type === 'turn-start')).toBe(true);
      expect(events.some((e) => e.type === 'round')).toBe(true);
      expect(events.some((e) => e.type === 'turn-commit')).toBe(true);
      expect(logText).not.toContain('synthetic-browser-key');

      // Import the example package into the lab.
      const baseCount = ((await (await page.request.get('/api/lab')).json()).stories as unknown[]).length;
      await page.getByRole('button', { name: 'Back to Library', exact: true }).click();
      await page.getByTestId('lab-file').setInputFiles({ name: 'example-package.zip', mimeType: 'application/zip', buffer: pkg });
      const dialog = page.getByRole('dialog', { name: 'Import story package', exact: true });
      await expect(dialog).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`${name}-lab-import.png`), animations: 'disabled' });
      await dialog.getByRole('button', { name: 'Import into lab', exact: true }).click();
      await expect(dialog.getByTestId('import-result')).toContainText('Imported into the lab', { timeout: 30_000 });
      await page.screenshot({ path: testInfo.outputPath(`${name}-lab-import-done.png`), animations: 'disabled' });
      await dialog.getByRole('button', { name: /^(Done|Close)/ }).first().click();
      const labList = (await (await page.request.get('/api/lab')).json()).stories as Array<{ id: string; title: string }>;
      expect(labList.length).toBe(baseCount + 1);

      // Protected stories never create lab files.
      const marker = `SNLABPROT${name.toUpperCase()}`;
      await openLibrary(page);
      await page.getByTestId('lab-card').first().waitFor();
      await createStory(page, { title: `Protected ${name}`, premise: `${PREMISE} ${marker}` });
      await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
      await finishReply(page);
      const after = (await (await page.request.get('/api/lab')).json()).stories as unknown[];
      expect(after.length).toBe(baseCount + 1);
      const scan = await scanServer(page, [marker]);
      expect(Object.values(scan.found).flat().filter((f) => f.includes('lab'))).toEqual([]);

      // Transcript page renders.
      await page.goto(`/api/lab/${id}/transcript`);
      await page.screenshot({ path: testInfo.outputPath(`${name}-lab-transcript.png`), animations: 'disabled' });

      expect(errors).toEqual([]);
      expect([...destinations].filter((d) => d !== '127.0.0.1')).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

test('a stale tab shows the conflict banner instead of overwriting', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: APP });
  const page = await context.newPage();
  try {
    await signIn(page);
    await connect(page);
    await page.request.post(`${PROVIDER}/__test/reset`);
    await openLibrary(page).catch(() => undefined);
    await page.getByTestId('lab-title').fill('Stale lab');
    await page.getByTestId('lab-premise').fill(PREMISE);
    await page.getByTestId('lab-create').click();
    await expect(page.locator('.reader-title')).toHaveText('Stale lab', { timeout: 20_000 });
    await expect(page.locator('.save-indicator')).toHaveClass(/\bsaved\b/, { timeout: 20_000 });
    const id = (await (await page.request.get('/api/lab')).json()).stories.find((s: { title: string }) => s.title === 'Stale lab').id as string;
    const cur = await (await page.request.get(`/api/lab/${id}`)).json() as { story: Record<string, unknown>; updatedAt: number };
    const put = await page.request.put(`/api/lab/${id}`, { data: { base: cur.updatedAt, story: { ...cur.story, title: 'Changed elsewhere' } }, headers: { Origin: APP } });
    expect(put.ok()).toBe(true);
    await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
    await finishReply(page);
    await expect(page.getByText(/changed (in|on) another|another tab|newer version/i).first()).toBeVisible({ timeout: 20_000 });
  } finally {
    await context.close();
  }
});
test('lab and protected stories are mutually exclusive', async ({ browser }, testInfo) => {
  testInfo.setTimeout(120_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: APP });
  const page = await context.newPage();
  const lockedTitle = 'Exclusive protected';
  const labTitle = 'Exclusive lab';
  try {
    await signIn(page);
    await connect(page);
    await page.request.post(`${PROVIDER}/__test/reset`);
    await openLibrary(page).catch(() => undefined);
    await createStory(page, { title: lockedTitle });
    await lockStory(page, lockedTitle);

    await page.getByTestId('lab-title').fill(labTitle);
    await page.getByTestId('lab-premise').fill(PREMISE);
    await page.getByTestId('lab-create').click();
    await expect(page.locator('.reader-title')).toHaveText(labTitle, { timeout: 20_000 });
    await expect(page.locator('.lab-badge')).toBeVisible();
    await expectSaved(page);

    // Opening a protected story from Settings → History replaces the lab story.
    await openSettings(page);
    const settings = page.getByRole('dialog', { name: 'Story settings', exact: true });
    await settings.getByText('History', { exact: true }).first().click();
    await unlockStory(page, lockedTitle);
    await expect(page.locator('.reader-title')).toHaveText(lockedTitle);
    await expect(page.locator('.lab-badge')).toHaveCount(0);
    await expectSaved(page);

    // Opening the lab story locks the protected one.
    await openLibrary(page);
    await page.getByTestId('lab-card').filter({ hasText: labTitle }).getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.locator('.reader-title')).toHaveText(labTitle, { timeout: 20_000 });
    await expect(page.locator('.lab-badge')).toBeVisible();
    await openLibrary(page);
    await expect(storyCard(page, lockedTitle).getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});
void openSettings;
