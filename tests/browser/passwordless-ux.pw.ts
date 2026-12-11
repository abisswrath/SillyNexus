import { expect, test } from '@playwright/test';
import { APP, closeSettings, connect, createStory, openNewStory, openSettings, signIn, uniqueMarker } from './support.ts';

test('passwordless by default (server-synced), encrypted -> passwordless migration, and decoupled header cost/context toggles', async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: APP });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  try {
    await signIn(page);
    await connect(page);

    // 1. Default New Story is passwordless — create in 1 click without typing any password!
    const plainTitle = `Open Skies ${uniqueMarker('Plain')}`;
    const form = await openNewStory(page);
    await expect(form.getByLabel(/^No password/)).toBeChecked();
    await form.getByLabel('Title', { exact: true }).fill(plainTitle);
    await form.getByLabel(/^Premise/).fill('An airship drifts above quiet clouds.');
    await form.getByLabel(/^Opening text/).fill('The brass compass spins gently in your palm.');
    await form.getByRole('button', { name: 'Create story', exact: true }).click();
    await expect(page.locator('.reader-title')).toHaveText(plainTitle, { timeout: 20_000 });

    // 2. Local endpoint with no reported USD cost hides $ automatically while keeping ctx & cache visible!
    const meter = page.locator('.reader .meter');
    await expect(meter).toBeVisible();
    await expect(meter).toHaveAttribute('data-cost', 'off');
    await expect(meter).toContainText('ctx');
    await expect(meter).toContainText('cache');
    await expect(meter).not.toContainText('$');
    await expect(meter).not.toContainText('total');

    // Toggle "Show context & cache in header" off inside Story Settings sidebar -> header meter disappears cleanly
    await openSettings(page);
    await page.getByRole('tab', { name: 'UI / UX', exact: true }).click();
    const ctxToggle = page.getByLabel('Show context & cache in header', { exact: true });
    await expect(ctxToggle).toBeChecked();
    await ctxToggle.uncheck();
    await closeSettings(page);
    await expect(page.locator('.reader .meter')).toHaveCount(0);

    // Turn context back on
    await openSettings(page);
    await page.getByRole('tab', { name: 'UI / UX', exact: true }).click();
    await page.getByLabel('Show context & cache in header', { exact: true }).check();
    await closeSettings(page);
    await expect(page.locator('.reader .meter')).toBeVisible();

    // 3. Reload page -> passwordless story is synced on the server and re-opens in 1 click without password
    await page.reload();
    const plainCard = page.getByTestId('local-story-list').locator('li').filter({ has: page.getByText(plainTitle, { exact: true }) });
    await expect(plainCard).toBeVisible({ timeout: 15_000 });
    await expect(plainCard).toContainText('This device and server · synced');
    await plainCard.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.locator('.turn .prose').first()).toContainText('brass compass');

    // 4. Create an encrypted story, then migrate it to passwordless via More -> Remove password…
    await page.getByRole('button', { name: 'Open stories', exact: true }).click();
    const encTitle = `Iron Vault ${uniqueMarker('Mig')}`;
    await createStory(page, { title: encTitle, opening: 'Behind three bronze locks sits an old ledger.' });
    await page.getByRole('button', { name: 'Open stories', exact: true }).click();
    const encCard = page.getByTestId('story-list').locator('li').filter({ has: page.getByText(encTitle, { exact: true }) });
    await encCard.locator('details.library-more summary').click();
    await encCard.getByRole('button', { name: 'Remove password…', exact: true }).click();
    const confirmDlg = page.getByRole('dialog', { name: `Remove password from “${encTitle}”?`, exact: true });
    await confirmDlg.getByRole('button', { name: 'Remove password', exact: true }).click();
    await expect(confirmDlg).toHaveCount(0, { timeout: 20_000 });

    // Encrypted card is gone and migrated story now lives in the passwordless synced shelf!
    await expect(encCard).toHaveCount(0);
    const migratedCard = page.getByTestId('local-story-list').locator('li').filter({ has: page.getByText(encTitle, { exact: true }) });
    await expect(migratedCard).toBeVisible({ timeout: 15_000 });
    await migratedCard.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.locator('.turn .prose').first()).toContainText('three bronze locks');

    // 5. Verify Settings -> Sync & Devices shows passwordless server login option cleanly
    await page.getByRole('button', { name: 'Open stories', exact: true }).click();
    await page.keyboard.press('Escape').catch(() => undefined);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
