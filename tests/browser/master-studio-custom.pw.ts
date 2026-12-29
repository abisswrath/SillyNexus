import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { APP, signIn, storyAction } from './support.ts';

const SHOTS = 'test-results/visual-check';

test('desktop: Master Vault + Create Storyline + Character Panel + Theater VN mode + deleting linked story clears count', async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: APP });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await signIn(page);

    // 1. Set up Master Vault with one strong master password
    await page.getByRole('button', { name: 'Set up Master Vault…' }).click();
    const setupDlg = page.getByRole('dialog', { name: 'Set up Master Vault' });
    await setupDlg.getByLabel('Password', { exact: true }).fill('master-vault-aurora-2026');
    await setupDlg.getByLabel('Confirm password', { exact: true }).fill('master-vault-aurora-2026');
    await setupDlg.getByRole('button', { name: 'Create & unlock Master Vault' }).click();
    await expect(page.getByText('Master Vault unlocked')).toBeVisible();
    await expect(page.getByText('0 stories linked')).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/01-library-master-vault.png`, animations: 'disabled' });

    // 1.5 Workspace navigation opens Settings and Changelog as full pages.
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByTestId('settings-page')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('tab', { name: 'Updates & Privacy', exact: true }).click();
    await page.getByRole('button', { name: /Open detailed Changelog/ }).click();
    await expect(page.getByTestId('changelog-page')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText('v0.6.0').first()).toBeVisible();
    await page.getByLabel('Filter changelog').fill('Story Architect');
    await expect(page.getByText('AI Story Architect Agent inside Create Storyline')).toBeVisible();
    await page.getByRole('button', { name: 'Library', exact: true }).click();

    // 2. Open Create Storyline from the Library (full page, no drawer!), load a blueprint with Character Sheets, create in 1 click
    await page.getByRole('main').getByRole('button', { name: 'Create Storyline' }).click();
    await expect(page.getByTestId('storyline-creator')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: 'Templates / 1-Shot', exact: true }).click();
    await page.getByRole('button', { name: /Chronicles of the Rift/ }).click();
    await page.getByRole('tab', { name: 'Advanced', exact: true }).click();
    await page.getByRole('switch', { name: 'Enable Character Sheets & Inventory', exact: true }).check();
    await page.getByRole('tab', { name: 'Save', exact: true }).click();
    await page.getByRole('button', { name: /Save & Play Storyline/ }).first().click();

    // 3. Story opens directly with selectable openings + fixed Character Panel on wide desktop
    await expect(page.getByRole('heading', { name: 'Chronicles of the Rift' }).first()).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: /Rain at the Lower Docks/ }).click();
    await expect(page.locator('.turn .prose').first()).toContainText('Astral Harbor');
    await expect(page.locator('.cp-fixed')).toBeVisible();

    // 4. Switch to Theater VN mode via header toggle — overlay scrim must stay closed, HUD appears cleanly
    await page.locator('.layout-toggle').click();
    await expect(page.locator('.app.reader')).toHaveAttribute('data-layout', 'theater');
    await expect(page.locator('.cp-scrim')).toHaveCount(0);
    await expect(page.locator('.protag-hud')).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/04-theater-vn-mode.png`, animations: 'disabled' });
    await page.locator('.layout-toggle').click();

    // 5. Return to Home Library (encrypted story stays unlocked in memory, linked count = 1), lock, reload, unlock once, and reopen in 1 click
    await page.getByRole('button', { name: 'Back to Library', exact: true }).click();
    await expect(page.getByText('1 story linked')).toBeVisible();
    await page.getByRole('button', { name: /Lock vault/ }).click();
    await expect(page.getByText('Master Vault locked')).toBeVisible();
    await page.reload();
    await expect(page.getByText('Master Vault locked')).toBeVisible();

    await page.getByRole('button', { name: 'Unlock Master Vault' }).click();
    const unlockDlg = page.getByRole('dialog', { name: /Unlock “Master Vault”/ });
    await unlockDlg.getByLabel('Password', { exact: true }).fill('master-vault-aurora-2026');
    await unlockDlg.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(page.getByText('Master Vault unlocked')).toBeVisible();
    await expect(page.getByText('1 story linked')).toBeVisible();

    await page.locator('[data-testid="story-list"] li').filter({ hasText: 'Chronicles of the Rift' }).getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.locator('.turn .prose').first()).toContainText('Astral Harbor');

    // 6. Lock vault again, then click Unlock directly on the story card using the Master Vault password (1-step unlock + open)
    await page.getByRole('button', { name: 'Back to Library', exact: true }).click();
    await page.getByRole('button', { name: /Lock vault/ }).click();
    await expect(page.getByText('Master Vault locked')).toBeVisible();
    await page.locator('[data-testid="story-list"] li').filter({ hasText: 'Chronicles of the Rift' }).getByRole('button', { name: 'Unlock', exact: true }).click();
    const directDlg = page.getByRole('dialog', { name: /Unlock “Chronicles of the Rift”/ });
    await directDlg.getByLabel('Password', { exact: true }).fill('master-vault-aurora-2026');
    await directDlg.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(page.locator('.turn .prose').first()).toContainText('Astral Harbor');

    // 7. Lock story, delete the linked story while Master Vault is unlocked -> linked count drops to 0 immediately & stays 0 after reload (no ghosts!)
    await page.getByRole('button', { name: 'Lock story', exact: true }).click();
    await expect(page.getByText('1 story linked')).toBeVisible();
    const card = page.locator('[data-testid="story-list"] li').filter({ hasText: 'Chronicles of the Rift' });
    await card.locator('details.library-more summary').click();
    await card.getByRole('button', { name: 'Delete…', exact: true }).click();
    const delDlg = page.getByRole('dialog', { name: /Delete “Chronicles of the Rift”/ });
    await delDlg.getByRole('button', { name: 'Delete story', exact: true }).click();
    await expect(delDlg).toHaveCount(0);
    await expect(page.getByText('0 stories linked')).toBeVisible();

    await page.reload();
    await page.getByRole('button', { name: 'Unlock Master Vault' }).click();
    const reUnlock = page.getByRole('dialog', { name: /Unlock “Master Vault”/ });
    await reUnlock.getByLabel('Password', { exact: true }).fill('master-vault-aurora-2026');
    await reUnlock.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(page.getByText('0 stories linked')).toBeVisible();

    // 8. Several files at once: each story gets its own key in the vault, and opens after locking everything.
    const titles = ['Harbor', 'Orchard'].map((t) => `${t} ${Date.now().toString(36)}`);
    await page.getByTestId('import-drop').locator('input[type=file]').setInputFiles(titles.map((title) => ({ name: `${title}.json`, mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ format: 'sillynexus.story', version: 2, story: { title, premise: 'Synthetic.', opening: `${title} wakes.`, cast: [{ name: `Keeper of ${title}`, isPlayer: true }] } })) })));
    const bulk = page.getByRole('dialog', { name: 'Import several stories', exact: true });
    await expect(bulk.getByRole('radio', { name: 'Master Vault' })).toBeChecked();
    await bulk.getByRole('button', { name: 'Import 2 stories', exact: true }).click();
    await expect(bulk.getByTestId('bulk-result')).toContainText('Imported 2 stories.', { timeout: 60_000 });
    await bulk.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page.getByText('2 stories linked')).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: 'Unlock Master Vault' }).click();
    await reUnlock.getByLabel('Password', { exact: true }).fill('master-vault-aurora-2026');
    await reUnlock.getByRole('button', { name: 'Unlock', exact: true }).click();
    let copy = Buffer.alloc(0), password = '';
    for (const title of titles) {
      const imported = page.locator('[data-testid="story-list"] li').filter({ hasText: title });
      await imported.getByRole('button', { name: 'Open', exact: true }).click();
      await expect(page.locator('.turn .prose').first()).toContainText(`${title} wakes.`);
      await page.getByRole('button', { name: 'Lock story', exact: true }).click();
      if (title === titles[1]) {
        // The vault made up this password and is about to forget it, so the export shows it.
        const download = page.waitForEvent('download');
        await (await storyAction(imported, 'Export')).click();
        copy = readFileSync(await (await download).path());
        const shown = page.getByRole('dialog', { name: 'Save this password', exact: true });
        password = (await shown.getByTestId('recovery-key').textContent())!;
        await shown.getByLabel('I saved it').check();
        await shown.getByRole('button', { name: 'Done', exact: true }).click();
      }
      await (await storyAction(imported, 'Delete…')).click();
      await page.getByRole('dialog', { name: `Delete “${title}”?` }).getByRole('button', { name: 'Delete story', exact: true }).click();
      await expect(imported).toHaveCount(0);
    }

    // 9. With the story and its key gone from the vault, the exported copy opens on its own.
    await page.getByRole('button', { name: /Lock vault/ }).click();
    await page.getByTestId('import-drop').locator('input[type=file]').setInputFiles({ name: 'orchard.json', mimeType: 'application/json', buffer: copy });
    const restored = page.locator('[data-testid="story-list"] li').filter({ hasText: titles[1]! });
    await restored.getByRole('button', { name: 'Unlock', exact: true }).click();
    const own = page.getByRole('dialog', { name: `Unlock “${titles[1]}”`, exact: true });
    await own.getByLabel('Password', { exact: true }).fill(password);
    await own.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(page.locator('.turn .prose').first()).toContainText(`${titles[1]} wakes.`);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
