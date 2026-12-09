import { test, expect } from '@playwright/test';
import { APP, signIn } from './support.ts';

const SHOTS = 'test-results/visual-check';

test('desktop: Master Vault + Story Studio + Custom Functions + Theater VN mode', async ({ browser }) => {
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
    await page.screenshot({ path: `${SHOTS}/01-library-master-vault.png`, animations: 'disabled' });

    // 2. Open Story Studio, load a starter blueprint with RPG + Affinity pack, create in 1 click (no story password prompt!)
    await page.getByRole('button', { name: 'Story Studio' }).click();
    const studioDlg = page.getByRole('dialog', { name: 'Story Studio' });
    await expect(studioDlg.getByText('Starter blueprints')).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/02-story-studio-blueprints.png`, animations: 'disabled' });
    await studioDlg.getByRole('button', { name: /Chronicles of the Rift/ }).click();
    await studioDlg.getByLabel('Mechanics pack').selectOption('rpg_affinity');
    await page.screenshot({ path: `${SHOTS}/03-story-studio-editor.png`, animations: 'disabled' });
    await studioDlg.getByRole('button', { name: /Create & Play Story/ }).click();

    // 3. Story opens directly with selectable openings + Protagonist HUD visible
    await expect(page.getByRole('heading', { name: 'Chronicles of the Rift' }).first()).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: /Rain at the Lower Docks/ }).click();
    await expect(page.locator('.turn .prose').first()).toContainText('Astral Harbor');
    await expect(page.locator('.protag-hud')).toBeVisible();

    // 4. Switch to Theater VN mode via header toggle & inspect visually
    await page.getByRole('button', { name: 'Reader', exact: true }).click();
    await expect(page.locator('.app.reader')).toHaveAttribute('data-layout', 'theater');
    await page.screenshot({ path: `${SHOTS}/04-theater-vn-mode.png`, animations: 'disabled' });

    // 5. Open Custom Functions tab directly from the HUD, run a 0-token sandbox test and apply it
    await page.locator('.protag-hud').getByRole('button', { name: /Functions/ }).click();
    const sheetsDlg = page.getByRole('dialog', { name: 'Sheets', exact: true });
    await expect(sheetsDlg.getByText('update_relationship', { exact: true })).toBeVisible();
    await sheetsDlg.locator('details.cf-card summary').filter({ hasText: 'update_relationship' }).click();
    await sheetsDlg.getByRole('button', { name: 'Test function (0 tokens)' }).click();
    await sheetsDlg.getByLabel(/character \(string/).fill('Lyra Vance');
    await sheetsDlg.getByLabel(/delta \(integer/).fill('35');
    await sheetsDlg.getByLabel(/mood \(string/).fill('Intrigued');
    await sheetsDlg.getByRole('button', { name: 'Run & apply' }).click();
    await expect(sheetsDlg.getByRole('status')).toContainText('[Applied to story]');
    await page.screenshot({ path: `${SHOTS}/05-custom-functions-creator.png`, animations: 'disabled' });

    // Switch to Tables & Notes tab and verify the updated Relationships row
    await sheetsDlg.getByRole('tab', { name: /Tables & Notes/ }).click();
    await sheetsDlg.locator('details.cf-card summary').filter({ hasText: 'Relationships' }).click();
    await expect(sheetsDlg.locator('.cf-table')).toContainText('Lyra Vance');
    await page.screenshot({ path: `${SHOTS}/06-custom-tables.png`, animations: 'disabled' });
    await page.getByRole('button', { name: /^Close/ }).first().click();

    // 6. Lock entire Master Vault, reload page, unlock Master Vault once, and re-open story in 1 click without story password
    await page.getByRole('button', { name: 'Open stories' }).click();
    await page.getByRole('button', { name: /Lock vault/ }).click();
    await expect(page.getByText('Master Vault locked')).toBeVisible();
    await page.reload();
    await expect(page.getByText('Master Vault locked')).toBeVisible();

    await page.getByRole('button', { name: 'Unlock Master Vault' }).click();
    const unlockDlg = page.getByRole('dialog', { name: /Unlock “Master Vault”/ });
    await unlockDlg.getByLabel('Password', { exact: true }).fill('master-vault-aurora-2026');
    await unlockDlg.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(page.getByText('Master Vault unlocked')).toBeVisible();

    await page.locator('[data-testid="story-list"] li').filter({ hasText: 'Chronicles of the Rift' }).getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.locator('.turn .prose').first()).toContainText('Astral Harbor');
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
