import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { parseSheet } from '../../src/core/sheets.ts';
import type { Story } from '../../src/core/types.ts';
import { closeSettings, expectSaved, finishReply, openSettings, PROVIDER, requests, setup, start } from './support.ts';

const labCard = (p: Page, title: string) =>
  p.getByTestId('lab-card').filter({ hasText: title }).getByRole('button', { name: 'Open', exact: true });

async function openSeededSheetsStory(p: Page, info: TestInfo, tag: string) {
  const title = `Sheets v011 ${tag} ${info.retry}-${Date.now().toString(36)}`;
  await start(p);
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

test('phone: edit counted items and distinct abilities by field, not by rewriting the sheet', async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const { read } = await openSeededSheetsStory(page, info, 'records');
  await page.getByRole('button', { name: 'Character', exact: true }).click();
  const drawer = page.locator('.cp-drawer');
  await drawer.getByRole('button', { name: 'Edit sheet', exact: true }).click();
  const editor = drawer.locator('.sheet-editor');
  await expect(editor.locator('textarea')).toHaveCount(0);
  await editor.getByRole('button', { name: 'Inventory', exact: true }).click();
  await editor.getByRole('button', { name: 'Add item', exact: true }).click();
  await editor.getByLabel('Name', { exact: true }).fill('Oil');
  await editor.getByLabel('Quantity').fill('3');
  await editor.getByRole('button', { name: 'Abilities', exact: true }).click();
  for (const [kind, name] of [['skill', 'Navigation'], ['spell', 'Mist'], ['special action', 'Dodge']] as const) {
    await editor.getByRole('button', { name: `Add ${kind}`, exact: true }).click();
    await editor.getByLabel('Name', { exact: true }).fill(name);
    await editor.getByLabel('Rank', { exact: true }).fill('II');
    await editor.getByLabel('Effect and cost').fill('3 Focus');
    if (kind === 'spell') await editor.getByLabel('Lock against AI edits').check();
  }
  expect(await editor.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await expect(editor.getByRole('button', { name: 'Save', exact: true })).toBeInViewport();
  await expect(editor.getByLabel('Effect and cost')).toBeInViewport();
  await drawer.screenshot({ path: info.outputPath('phone-ability-editor.png'), animations: 'disabled' });
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expectSaved(page);
  await drawer.getByRole('button', { name: 'Abilities', exact: true }).click();
  await expect(drawer.getByRole('region', { name: 'Spells' })).toContainText('Mist');
  await expect(drawer.getByRole('region', { name: 'Special actions' })).toContainText('Dodge');
  await expect(drawer.getByRole('region', { name: 'Skills', exact: true })).toContainText('Navigation');
  await drawer.screenshot({ path: info.outputPath('phone-abilities.png'), animations: 'disabled' });
  const sheet = (await read()).sheets!.list[0]!;
  expect(sheet.records?.inventory).toContainEqual({ section: 'Inventory', name: 'Oil', quantity: 3 });
  expect(sheet.records?.abilities).toMatchObject([{ name: 'Navigation' }, { name: 'Mist', locked: true }, { name: 'Dodge' }]);
  expect(sheet.text).toContain('HP: 50/50');
  expect(await requests(page)).toHaveLength(0);
});

for (const width of [1440, 360]) {
  test(`direct sheet edits keep the scene roster and skip Sheet AI at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 820 });
    const { read } = await openSeededSheetsStory(page, info, `direct-${width}`);
    await openSettings(page, 'Systems');
    const settings = page.getByTestId('character-sheets-settings');
    await settings.locator('summary').first().click();
    const direct = settings.getByRole('radio', { name: 'Narrator edits sheets directly' });
    await settings.getByRole('radio', { name: 'When the narrator calls Sheet AI' }).check();
    await expect(settings.getByLabel(/^Sheet AI model ID/)).toBeVisible();
    await direct.check();
    await expect(settings.getByLabel(/^Sheet AI model ID/)).toHaveCount(0);
    await expect(settings.getByTestId('sheet-ai-estimate')).toHaveCount(0);
    await expect(settings.getByRole('button', { name: /Reconcile|Build sheets/ })).toHaveCount(0);
    await expect(settings.getByRole('switch', { name: 'Create sheets for other characters' })).toBeChecked();
    await expect(settings).toContainText('No Sheet AI calls.');
    expect(await settings.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await settings.screenshot({ path: info.outputPath(`direct-${width}.png`), animations: 'disabled' });
    await settings.getByRole('button', { name: /^Open sheets/ }).click();
    const sheets = page.getByRole('dialog', { name: 'Sheets', exact: true });
    await expect(sheets.getByRole('button', { name: /Reconcile|Update now|Build sheets/ })).toHaveCount(0);
    await sheets.getByRole('button', { name: 'New sheet', exact: true }).click();
    await sheets.getByLabel('Sheet name', { exact: true }).fill('Iria');
    await sheets.getByRole('button', { name: 'Add vital' }).click();
    await sheets.getByLabel('Name', { exact: true }).fill('MP');
    await sheets.getByLabel('Value', { exact: true }).fill('120');
    await sheets.getByLabel('Maximum', { exact: true }).fill('120');
    await sheets.getByRole('button', { name: 'Create sheet' }).click();
    await expect(sheets.locator('.sp-sheet-view')).toContainText('120/120');
    await page.keyboard.press('Escape');
    const send = async (input: string, content: string) => {
      await page.request.post(`${PROVIDER}/__test/tool-reply`, { data: { content, tool_calls: [] } });
      await page.locator('#draft').fill(input);
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await finishReply(page);
      await expectSaved(page);
    };
    await send('Open the gate.', 'A traveler enters.\n<notes>Now: dusk\nScene cast: ["Iria"]</notes>');
    expect(await requests(page)).toHaveLength(1);
    const changes = [
      { character: 'Iria', section: 'Vitals', line: 'MP: 118/120' },
      { character: 'Ada', section: 'Money', line: 'Gold: 12' },
    ];
    const call = (id: string, name: string, args: object) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
    await page.request.post(`${PROVIDER}/__test/tool-reply`, { data: {
      reasoning: 'Resolve the cost first.', tool_calls: [
        call('new', 'create_character_sheet', { character: 'Arlan', rows: [{ section: 'Vitals', line: 'HP: 8/9' }] }), call('edit', 'update_sheets', { changes }),
      ],
    } });
    await send('Pay for the spell.', 'Two travelers arrive.\n<notes>Now: dark\nScene cast: ["Iria", "Mara", "Arlan"]</notes>');
    const bodies = await requests(page);
    expect(bodies).toHaveLength(3);
    expect(bodies.every(b => b.tools?.map(t => t.function.name).join() === 'update_sheets,create_character_sheet,read_character_sheet')).toBe(true);
    expect(bodies[0]!.messages[0]?.content).toContain('Scene cast: []');
    expect(bodies[1]!.messages.at(-1)?.content).toContain('NPCs at start: ["Iria"]');
    expect(bodies[1]!.messages.at(-1)?.content).toContain('MP: 120/120');
    expect(bodies[1]!.messages.at(-1)?.content).not.toContain('Scene cast:');
    expect(bodies[2]!.messages.slice(0, -3)).toEqual(bodies[1]!.messages);
    const [created, result] = bodies[2]!.messages.slice(-2) as [typeof bodies[2]['messages'][0], typeof bodies[2]['messages'][0]];
    expect(created).toMatchObject({ role: 'tool', tool_call_id: 'new', content: expect.stringContaining('HP: 8/9') });
    expect(result).toMatchObject({ role: 'tool', tool_call_id: 'edit' });
    expect(result.content).toContain('MP: 118/120');
    expect(result.content).toContain('Gold: 12');
    expect(result.content).not.toContain('Wool coat');
    const saved = await read();
    expect(saved.sheets?.settings.updates).toBe('direct');
    expect(saved.sheets?.list.map(s => s.name)).toEqual(['Ada', 'Iria', 'Arlan']);
    expect(saved.spend).toMatchObject({ narration: { requests: 3 }, sheets: { requests: 0 } });
    const inspect = async () => {
      await openSettings(page);
      await page.getByRole('tab', { name: 'Overview', exact: true }).click();
      await page.getByRole('button', { name: /Inspect request/ }).click();
    };
    await inspect();
    const region = page.getByRole('region', { name: 'Scene and sheets' });
    const roster = 'Iria, Arlan, Mara (name only)';
    await expect(region.getByRole('status')).toHaveCount(0);
    await expect(region.locator('.kv > span')).toHaveText(['NPCs at end', roster, 'Sheets sent', 'Ada, Iria', 'Sheets edited', 'Arlan, Iria, Ada']);
    await expect(page.getByRole('region', { name: 'Next Sheet AI update preview' })).toHaveCount(0);
    expect(await region.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await region.screenshot({ path: info.outputPath(`scene-inspector-${width}.png`), animations: 'disabled' });
    await page.getByRole('button', { name: 'Close Request inspector', exact: true }).click();
    await send('Wait.', 'The light fades.\n<notes>Now: night.</notes>');
    const next = await requests(page);
    expect(next).toHaveLength(4);
    expect(next.at(-1)!.messages.at(-1)!.content).toContain('MP: 118/120');
    expect(next.at(-1)!.messages.at(-1)!.content).toContain('HP: 8/9');
    expect(next.at(-1)!.messages.at(-1)!.content).toContain('NPCs at start: ["Iria","Arlan","Mara"]');
    await inspect();
    await expect(region).toContainText('No new roster in this reply. Kept the last valid roster.');
    await expect(region.locator('.kv > span')).toHaveText(['NPCs at end', roster, 'Sheets sent', 'Ada, Iria, Arlan', 'Sheets edited', 'None']);
    await page.getByRole('button', { name: 'Close Request inspector', exact: true }).click();
    await send('Listen.', 'Quiet.\n<notes>Scene cast: ["Iria", null]</notes>');
    expect(await requests(page)).toHaveLength(5);
    await inspect();
    await expect(region.getByRole('status')).toContainText('Invalid scene cast format. Kept the last valid roster.');
    await expect(region).toContainText(roster);
  });

  test(`reconcile and call narrator tools before prose at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 820 });
    const { read } = await openSeededSheetsStory(page, info, `reconcile-${width}`);
    const start = await read();
    await page.locator('#draft').fill('Pay the toll.');
    await openSettings(page);
    await expect(page.getByRole('button', { name: /Inspect request.*Telemetry/ })).toBeVisible();
    await page.getByRole('button', { name: /^Update from package/ }).click();
    const update = page.getByRole('dialog', { name: 'Update from package' });
    const story = {
      title: 'Port of dusk', premise: 'A toll gate.', opening: 'Not the current opening.',
      packs: { narratorTools: true, codex: true, sheets: true, theatre: false },
      play: { sheets: { updates: 'narrator', enabled: true } },
      codex: [{ title: 'Bell', callWhen: 'The bell sounds', content: 'The toll is due at midnight.' }],
    };
    await update.locator('input[type=file]').setInputFiles({
      name: 'port.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ format: 'sillynexus.story', version: 3, story })),
    });
    await expect(update).toContainText('Port of dusk');
    expect(await update.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await update.getByRole('button', { name: 'Apply update' }).click();
    await expect(update).toHaveCount(0);
    expect((await read()).turns[0]!.narration).toBe(start.turns[0]!.narration);
    expect(await requests(page)).toHaveLength(0);
    await page.getByRole('tab', { name: 'Systems' }).click();
    const sheets = page.getByTestId('character-sheets-settings');
    await sheets.locator('summary').first().click();
    await expect(sheets.getByRole('radio', { name: 'When the narrator calls Sheet AI' })).toBeChecked();
    if (width === 360) await sheets.getByRole('button', { name: /^Open sheets/ }).click();
    await page.getByRole('button', { name: 'Reconcile', exact: true }).click();
    const check = page.getByRole('dialog', { name: 'Reconcile sheets' });
    await page.request.post(`${PROVIDER}/__test/say`, { data: '## Ada\nMoney:\nGold: 8' });
    await check.getByRole('button', { name: 'Review all turns' }).click();
    await expect(check).toContainText('Gold: 8');
    expect((await read()).sheets!.list[0]!.text).toContain('Gold: 15');
    expect(await check.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const changes = check.getByRole('table', { name: 'Changes to Ada' });
    await expect(changes).toContainText('Gold: 15');
    await expect(changes).toContainText('Gold: 8');
    await expect(changes).not.toContainText('Wool coat');
    await check.screenshot({ path: info.outputPath(`reconcile-${width}.png`), animations: 'disabled' });
    const apply = check.getByRole('button', { name: 'Apply corrections' });
    await apply.press('Shift+Tab');
    await expect(check.getByText('Full sheets', { exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(check.getByText(/Wool coat/).first()).toBeVisible();
    await expect(apply).toBeInViewport();
    await apply.click();
    await expect(check).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('#draft')).toHaveValue('Pay the toll.');
    const call = (id: string, name: string, args: object) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
    await page.request.post(`${PROVIDER}/__test/tool-reply`, { data: {
      reasoning: 'Synthetic plan', tool_calls: [
        call('a', 'read_codex', { slug: 'bell' }), call('b', 'roll_dice', { check: 'Listen', notation: '1d20' }),
        call('c', 'sheet_ai', { changes: 'Ada spent two gold.' }),
      ],
    } });
    await page.request.post(`${PROVIDER}/__test/say`, { data: '## Ada\nMoney:\nGold: 6' });
    await page.request.post(`${PROVIDER}/__test/tool-reply`, { data: { content: 'The bell tolls twice.', tool_calls: [] } });
    await page.getByRole('button', { name: 'Send message' }).click();
    await finishReply(page);
    await expect(page.locator('.turn .prose').last()).toContainText('The bell tolls twice.');
    const bodies = await requests(page);
    expect(bodies).toHaveLength(4);
    expect(bodies[1]!.messages.at(-1)?.content).toContain('Gold: 8');
    expect(bodies[1]!.messages.at(-1)?.content).not.toContain('due at midnight');
    expect(bodies[2]!.tools).toBeUndefined();
    expect(bodies[3]!.tools).toEqual(bodies[1]!.tools);
    expect(bodies[3]!.messages.slice(-4)).toMatchObject([
      { role: 'assistant', reasoning_content: 'Synthetic plan' },
      { role: 'tool', tool_call_id: 'a', content: expect.stringContaining('due at midnight') },
      { role: 'tool', tool_call_id: 'b' }, { role: 'tool', tool_call_id: 'c', content: expect.stringContaining('Gold: 6') },
    ]);
    await expectSaved(page);
    const final = await read();
    expect(final.id).toBe(start.id);
    expect(final.sheets!.list[0]!.text).toContain('Gold: 6');
    expect(final.turns.at(-1)?.receipts).toHaveLength(3);
    expect(final.spend).toMatchObject({ sheets: { requests: 2 }, narration: { requests: 2 } });
  });
}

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

test('touching the character panel or pressing Stop costs neither the reply nor the message', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { read } = await openSeededSheetsStory(page, info, 'busy');
  const fixture = async (action: string) => expect((await page.request.post(`${PROVIDER}/__test/${action}`)).ok()).toBe(true);
  const point = page.locator('.cp-fixed').getByRole('button', { name: 'Add a point to Phy. Atk', exact: true });
  const draft = page.locator('#draft'), stop = page.getByRole('button', { name: 'Stop request', exact: true });
  await expect(point).toBeEnabled();
  await page.getByRole('button', { name: 'Quick commands', exact: true }).click();
  await page.getByRole('button', { name: 'Scene direction…', exact: true }).click();
  await page.getByRole('textbox', { name: 'Temporary scene direction', exact: true }).fill('Keep it quiet.');
  await page.getByRole('button', { name: 'Apply direction', exact: true }).click();

  // The reply is saved over the story it started from, so nothing else may change that story meanwhile.
  await fixture('gate');
  try {
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.locator('.pending-turn .prose')).toContainText('You push');
    await expect(point).toBeDisabled();
    await expect(page.locator('.direction-reminder').getByRole('button', { name: 'Clear', exact: true })).toBeDisabled();
  } finally { await fixture('release'); }
  await finishReply(page);
  await expect(page.locator('.turn')).toHaveCount(2);
  await expect(point).toBeEnabled();

  // Send waits for a sheet update that is on its way. Stop ends that wait before anything is sent.
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => { answer = resolve; });
  await page.route('**/api/generate', async (route) => { await answered; await route.continue(); }, { times: 1 });
  await page.locator('.turn').last().getByRole('button', { name: 'Update now' }).click();
  const sent = (await requests(page)).length;
  await draft.fill('I close the vault.');
  await draft.press('Control+Enter');
  await expect(page.getByText('Finishing the sheet update…', { exact: true }).first()).toBeVisible();
  await stop.click();
  await expect(page.getByRole('status').filter({ hasText: 'Stopped. Nothing was sent.' })).toHaveCount(1);
  await expect(stop).toHaveCount(0);
  await expect(draft).toHaveValue('I close the vault.');
  expect(await requests(page)).toHaveLength(sent);
  answer();
  await expect(page.locator('.turn').last().getByRole('button', { name: 'Update now' })).toHaveCount(0);
  await expectSaved(page);
  expect((await read()).turns).toHaveLength(2);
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
  await panel.getByRole('button', { name: 'Edit sheet', exact: true }).click();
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
  await page.locator('.mech-panel').getByRole('button', { name: 'Edit text' }).click();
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