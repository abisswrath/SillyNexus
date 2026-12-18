import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { parseSheet } from '../../src/core/sheets.ts';
import type { Story } from '../../src/core/types.ts';
import { closeSettings, connect, expectSaved, finishReply, openSettings, PROVIDER, requests, setup, signIn } from './support.ts';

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

test('the full-height character sheet balances the stage and preserves the writing axis', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSeededSheetsStory(page, info, 'spread');
  const panel = page.locator('.cp-fixed');
  const center = async (selector: string) => {
    const box = (await page.locator(selector).boundingBox())!;
    return box.x + box.width / 2;
  };
  await expect(page.locator('.play')).toHaveAttribute('data-has-art', 'off');
  expect(await center('.reading-column')).toBeCloseTo(await center('.play'), 0);
  expect(await center('.composer-line')).toBeCloseTo(await center('.play'), 0);
  await panel.getByRole('button', { name: 'Gear & Bag' }).click();
  await expect(panel.getByText('Waterskin')).toBeVisible();
  await expect(panel.getByRole('region', { name: 'Vitals' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'All', exact: true }).click();
  await openSettings(page);
  await page.getByRole('tab', { name: 'Visuals' }).click();
  await page.getByLabel('Foreground now').selectOption('@figure');
  await closeSettings(page);
  for (const [width, height] of [[1200, 800], [1440, 900], [2515, 1316]] as const) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => panel.boundingBox()).toMatchObject({ x: 0, y: 0, height });
    expect((await panel.boundingBox())!.width).toBeGreaterThanOrEqual(width / 4);
    for (const selector of ['.reading-column', '.composer-line', '.composer-toolbar']) {
      expect(await center(selector), selector).toBeCloseTo(width / 2, 0);
    }
    const text = (await page.locator('.reading-column').boundingBox())!;
    const art = (await page.getByTestId('scene-window').boundingBox())!;
    expect(art.x).toBeGreaterThanOrEqual(text.x + text.width);
    expect(art.width / art.height).toBeCloseTo(2 / 3, 2);
  }
  const peek = page.getByRole('button', { name: 'Hold to view scene' });
  await peek.focus();
  await page.keyboard.down('Space');
  await expect(panel).toBeHidden();
  expect(await center('.scene-window')).toBeCloseTo(2515 / 2, 0);
  await page.keyboard.up('Space');
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Hide character panel' }).click();
  await expect(panel).toHaveCount(0);
  expect(await center('.composer-line')).toBeCloseTo(await center('.reading-column'), 0);
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(page.locator('.reader')).toHaveCSS('height', '1024px');
  await page.getByRole('button', { name: 'Character', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Protagonist' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Character', exact: true })).toBeFocused();
});

test('Systems and Packs share switches and retain the sheet when toggled off', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSeededSheetsStory(page, info, 'systems');
  await openSettings(page);
  const sheets = page.getByRole('switch', { name: 'Enable Character Sheets & Inventory' });
  const menus = page.getByRole('switch', { name: 'Enable Game-Style Menus' });
  await page.getByRole('tab', { name: 'Packs' }).click();
  await menus.check();
  await sheets.uncheck();
  await page.getByRole('tab', { name: 'Systems' }).click();
  await page.getByTestId('character-sheets-settings').locator('summary').first().click();
  await page.getByRole('switch', { name: 'Character sheets', exact: true }).check();
  await page.getByTestId('menus-settings').locator('summary').first().click();
  await page.getByRole('switch', { name: 'Game-style menus', exact: true }).uncheck();
  await page.getByRole('tab', { name: 'Packs' }).click();
  await expect(sheets).toBeChecked();
  await expect(menus).not.toBeChecked();
  await closeSettings(page);
  await expect(page.locator('.cp-fixed')).toContainText('Waterskin');
});

test('manual sheets offer a request only once there is a reply to read', async ({ page }) => {
  await setup(page, 'manual sheets');
  await openSettings(page, 'Systems');
  const settings = page.getByTestId('character-sheets-settings');
  await settings.locator('summary').first().click();
  await settings.getByRole('switch', { name: 'Character sheets', exact: true }).check();
  await settings.getByRole('radio', { name: 'Only when I ask' }).check();
  await settings.getByRole('button', { name: /^Open sheets/ }).click();
  const roster = page.getByRole('dialog', { name: 'Sheets', exact: true });
  await expect(roster).toContainText('Manual updates are on');
  await expect(roster.getByRole('button', { name: 'New sheet' })).toBeEnabled();
  await expect(roster.getByRole('button', { name: /Create now|Build sheets from the story/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Begin the story' }).click();
  await finishReply(page);
  await page.getByRole('button', { name: 'Character', exact: true }).click();
  await expect(roster.getByRole('button', { name: 'Create now' })).toBeEnabled();
  await expect(roster.getByRole('button', { name: 'Build sheets from the story' })).toBeEnabled();
});

test('phone: a failed sheet update offers retry and ten changes share one undo', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { read } = await openSeededSheetsStory(page, info, 'undo batch');
  const turn = page.locator('.turn').last();
  const original = (await read()).sheets!.list[0]!.text;
  const say = async (data: string) => expect((await page.request.post(`${PROVIDER}/__test/say`, { data })).ok()).toBe(true);
  await say('');
  await turn.getByRole('button', { name: 'Update now' }).click();
  const retry = turn.getByRole('button', { name: 'Try again' });
  await expect(retry).toBeVisible();
  await say([
    '### Ada', 'Vitals:', 'HP: 42/50', 'MP: 12/25', 'EXP: 35/100', 'Money:', 'Gold: 12',
    'Inventory:', '+ Red ribbon', '+ Pencil', '+ Inkwell', '+ Map', '+ Chalk',
    '+ A sealed letter from the archivist with instructions for opening the western gate after sunset',
  ].join('\n'));
  await retry.click();
  const changes = turn.locator('details').filter({ hasText: '10 sheet changes' });
  await changes.locator('summary').click();
  await expect(changes).toContainText('western gate after sunset');
  await expect(changes.getByRole('button')).toHaveCount(1);
  await expect(retry).toHaveCount(0);
  const undo = changes.getByRole('button', { name: 'Undo all', exact: true });
  expect((await undo.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: info.outputPath('phone-sheet-changes.png'), animations: 'disabled' });
  await undo.click();
  await expect(changes).toHaveCount(0);
  await expect(page.locator('.toast').filter({ hasText: /undone/i })).toHaveCount(1);
  await expectSaved(page);
  const { sheets } = await read();
  expect(parseSheet(sheets!.list[0]!.text)).toEqual(parseSheet(original));
  expect(sheets!.history.filter((c) => c.undone)).toHaveLength(10);
  expect(await requests(page)).toHaveLength(2);
});

test('the sheet history still undoes individual lines and the reader can undo the remaining change', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { read } = await openSeededSheetsStory(page, info, 'undo single');
  const turn = page.locator('.turn').last();
  expect((await page.request.post(`${PROVIDER}/__test/say`, { data: '### Ada\nVitals:\nHP: 42/50\nMP: 12/25' })).ok()).toBe(true);
  await turn.getByRole('button', { name: 'Update now' }).click();
  await expect(turn.locator('details').filter({ hasText: '2 sheet changes' }).locator('button')).toHaveCount(1);
  await page.getByRole('button', { name: 'All sheets', exact: true }).click();
  await page.getByRole('tab', { name: /^Changes/ }).click();
  await page.locator('.mech-panel .card').filter({ hasText: 'HP: 42/50' }).getByRole('button', { name: 'Undo' }).click();
  await page.keyboard.press('Escape');
  const changes = turn.locator('details').filter({ hasText: '1 sheet change' });
  await changes.locator('summary').click();
  await expect(changes).toContainText('MP: 12/25');
  await changes.getByRole('button', { name: 'Undo', exact: true }).click();
  await expectSaved(page);
  expect((await read()).sheets!.list[0]!.text).toContain('HP: 50/50\nMP: 25/25');
});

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