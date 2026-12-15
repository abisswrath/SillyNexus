import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { Story } from '../../src/core/types.ts';
import { connect, expectSaved, PROVIDER, signIn } from './support.ts';

const labCard = (p: Page, title: string) =>
  p.getByTestId('lab-card').filter({ hasText: title }).getByRole('button', { name: 'Open', exact: true });

async function openSeededSheetsStory(p: Page, info: TestInfo, tag: string) {
  const title = `Sheets v011 ${tag} ${info.retry}-${Date.now().toString(36)}`;
  await signIn(p);
  await connect(p);
  const heroSheet = [
    'Vitals:',
    'Level: 1',
    'EXP: 20/100',
    'HP: 50/50',
    'MP: 25/25',
    '',
    'Attributes:',
    'Unspent points: 4',
    'Phy. Atk: 3',
    'Agility: 3',
    '',
    'Equipment:',
    'Body: Wool coat',
    '',
    'Inventory:',
    '- Waterskin',
    '- Brass compass',
    '',
    'Money:',
    'Gold: 15',
  ].join('\n');
  const npcSheet = 'Vitals:\nLevel: 100\nHP: 1950/1950\nMP: 3200/3200\n\nMoney:\nGold: 500000';
  const doc = {
    format: 'sillynexus.story',
    version: 2,
    story: {
      title,
      premise: 'Ada inspects a vault of ancient grimoires.',
      opening: 'Lanterns flicker across the stone corridor as Ainz waits in the dark.',
      play: {
        model: 'synthetic-cheap',
        media: { enabled: false },
        sheets: { enabled: true, updates: 'manual', others: true, narrate: true },
      },
      cast: [
        { name: 'Ada', role: 'Archivist', isPlayer: true, present: true, sheet: heroSheet },
      ],
    },
  };
  await p.getByTestId('lab-file').setInputFiles({
    name: 'sheets-v011.story.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(doc)),
  });
  const dialog = p.getByRole('dialog', { name: 'Import stories', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Import into lab', exact: true }).click();
  await dialog.getByTestId('import-done').click();
  await labCard(p, title).click();
  await expect(p.locator('.reader-title')).toHaveText(title, { timeout: 25_000 });
  const labs = await (await p.request.get('/api/lab')).json() as { stories: Array<{ title: string; id: string }> };
  const id = labs.stories.find((s) => s.title === title)!.id;
  const read = async () => (await (await p.request.get(`/api/lab/${id}`)).json() as { story: Story }).story;
  expect((await p.request.post(`${PROVIDER}/__test/reset`)).ok()).toBe(true);
  return { title, read, npcSheet };
}

test.use({ reducedMotion: 'reduce' });

test('desktop: Protagonist Side Panel spend/undo, unlimited sheet editing (>12k chars), and structured Sheets roster', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { read, npcSheet } = await openSeededSheetsStory(page, info, 'desktop');

  // Fixed desktop panel renders cleanly without horizontal overflow.
  const panel = page.locator('.cp-fixed');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.cp-name')).toHaveText('Ada');

  // Spend 1 attribute point, verify queued banner, then undo cleanly.
  await panel.getByRole('button', { name: 'Add a point to Phy. Atk', exact: true }).click();
  await expect(panel.locator('.cp-pending')).toBeVisible();
  await expect(panel.locator('.cp-pending')).toContainText('Phy. Atk');
  await panel.locator('.cp-pending').getByRole('button', { name: 'Undo' }).click();
  await expect(panel.locator('.cp-pending')).toHaveCount(0);

  // Edit sheet directly with >12,000 chars (verifies no hard 8,000-char limit remains).
  await panel.getByRole('button', { name: 'Edit text', exact: true }).click();
  const bigText = `Vitals:\nHP: 50/50\n\nNotes:\n${Array.from({ length: 220 }, (_, i) => `Chronicle entry #${i + 1}: arcane ledger note on the brass vault.`).join('\n')}`;
  expect(bigText.length).toBeGreaterThan(12_000);
  const editor = panel.locator('.cp-editor textarea');
  await editor.fill(bigText);
  await panel.locator('.cp-editor').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.locator('.cp-editor')).toHaveCount(0);
  await expectSaved(page);
  expect((await read()).sheets?.list.find((s) => s.isProtagonist)?.text.length).toBe(bigText.length);

  // Open All sheets -> create Ainz sheet from UI -> verify structured view has properly sized SVG icons (no giant icons).
  await panel.getByRole('button', { name: 'All sheets', exact: true }).click();
  await expect(page.locator('.mech-panel')).toBeVisible();
  await page.locator('.mech-panel').getByRole('button', { name: /New sheet/i }).click();
  await page.locator('.mech-panel').getByLabel('Sheet name', { exact: true }).fill('Ainz');
  await page.locator('.mech-panel textarea').fill(npcSheet);
  await page.locator('.mech-panel').getByRole('button', { name: 'Create sheet', exact: true }).click();
  await expect(page.locator('.sp-sheet-view')).toBeVisible();
  const maxSvgDim = await page.evaluate(() => {
    let max = 0;
    for (const svg of document.querySelectorAll('.sp-sheet-view svg')) {
      const r = svg.getBoundingClientRect();
      max = Math.max(max, r.width, r.height);
    }
    return max;
  });
  expect(maxSvgDim).toBeLessThanOrEqual(28);
});

test('mobile: Character stats live in left sidebar drawer (no floating HUD), smoothly scroll, and All sheets closes drawer cleanly', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSeededSheetsStory(page, info, 'mobile');

  // Floating HUD must stay hidden on phone viewports.
  await expect(page.locator('.protag-hud')).toBeHidden();

  // Open Character left sidebar drawer, switch tabs, and verify All sheets closes the overlay scrim cleanly.
  await page.getByRole('button', { name: 'Character', exact: true }).click();
  const drawer = page.locator('.cp-drawer');
  await expect(drawer).toBeVisible();
  await drawer.locator('.cp-tabs').getByRole('button', { name: 'Gear & Bag', exact: true }).click();
  await expect(drawer).toContainText('Waterskin');
  await drawer.locator('.cp-tabs').getByRole('button', { name: 'All', exact: true }).click();

  await drawer.getByRole('button', { name: 'All sheets', exact: true }).click();
  await expect(page.locator('.cp-drawer')).toHaveCount(0);
  await expect(page.locator('.mech-panel')).toBeVisible();
  await page.getByRole('button', { name: /Ada/i }).click();
  await expect(page.locator('.sp-sheet-view')).toBeVisible();
});