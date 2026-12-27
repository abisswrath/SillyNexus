import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { APP, PASSWORD, connect, createStory, finishReply, openLibrary, openNewStory, openSettings, closeSettings, requests, scanBrowser, scanServer, signIn, storyCard, uniqueMarker, unlockStory } from './support.ts';

const pw = 'synthetic protagonist password 2026';
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
const card = (p: Page) => p.getByTestId('protagonist-card');
async function showCard(p: Page) {
  if (!await card(p).isVisible()) await openLibrary(p);
  if (await card(p).getAttribute('open') === null) await card(p).locator('summary').click();
}
async function inspectPlayer(p: Page, name: string | null, appearance = '') {
  const closeLibrary = button(p, 'Close Stories');
  if (await closeLibrary.isVisible()) await closeLibrary.click();
  await openSettings(p);
  await p.getByRole('tab', { name: 'Overview', exact: true }).click();
  await p.locator('summary').filter({ hasText: 'Protagonist & cast' }).click();
  const cast = p.getByRole('complementary', { name: 'Cast' });
  if (name) {
    const player = cast.locator('details.sheet').filter({ has: p.getByText(name, { exact: true }) });
    await player.locator(':scope > summary').click();
    await expect(player.getByLabel('Protagonist (you)')).toBeChecked();
    await expect(player.getByLabel('Name', { exact: true })).toHaveValue(name);
    await expect(player.getByRole('textbox', { name: 'Appearance', exact: true })).toHaveValue(appearance);
  } else await expect(cast.locator('.cast-name')).toHaveCount(0);
  await closeSettings(p);
}

for (const [platform, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]] as const) {
  test(`saved protagonist: opt-in, independent protected copies and ${platform === 'desktop' ? 'ZIP' : 'JSON'} import (${platform})`, async ({ browser }, info) => {
    test.setTimeout(150_000);
    const ctx = await browser.newContext({ baseURL: APP, viewport: { width, height }, isMobile: platform === 'mobile', hasTouch: platform === 'mobile', reducedMotion: 'reduce' });
    const p = await ctx.newPage(); p.setDefaultTimeout(15_000);
    const name = uniqueMarker('HERO'), look = uniqueMarker('COAT'), title = `A new harbor ${Date.now()}`;
    const seed = { format: 'sillynexus.story', version: 2, story: { title: `A second harbor ${Date.now()}`, premise: 'The hall is quiet.',
      opening: 'A folded letter arrives.', cast: [{ name: 'Source protagonist', isPlayer: true }] } };
    const jsonFile = { name: 'harbor.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(seed)) };
    try {
      await signIn(p); await connect(p); await showCard(p);
      await card(p).getByRole('button', { name: /^Set up/ }).click();
      const setup = p.getByRole('dialog', { name: 'Set up saved protagonist' });
      await setup.getByLabel('Protagonist name', { exact: true }).fill(name);
      await setup.getByLabel('Appearance (optional)', { exact: true }).fill(look);
      await setup.screenshot({ path: info.outputPath(`protagonist-setup-${platform}.png`), animations: 'disabled' });
      await setup.getByLabel('Password', { exact: true }).fill(pw);
      await setup.getByLabel('Confirm password', { exact: true }).fill(pw);
      await setup.getByRole('button', { name: 'Encrypt and save' }).click(); await expect(setup).toHaveCount(0);
      await expect(card(p)).not.toContainText(name);
      await card(p).screenshot({ path: info.outputPath(`protagonist-locked-${platform}.png`) });
      // The unprotected Lab must never offer to copy the saved profile.
      await p.getByTestId('lab-file').setInputFiles(jsonFile);
      const lab = p.getByRole('dialog', { name: 'Import stories', exact: true });
      await expect(lab.getByRole('button', { name: 'Import into lab' })).toBeVisible();
      await expect(lab.getByTestId('protagonist-option')).toHaveCount(0);
      await lab.getByRole('button', { name: 'Cancel' }).click();

      const f = await openNewStory(p);
      await f.getByLabel('Title', { exact: true }).fill(title); await f.getByLabel(/^Premise/).fill('A sealed envelope waits.');
      await f.getByLabel('AI background & foreground picker').uncheck();
      await expect(f.getByLabel('Use my saved protagonist')).not.toBeChecked();
      await f.getByLabel('Use my saved protagonist').check(); await f.getByLabel('Protagonist password').fill('incorrect fixture password');
      await f.getByLabel('Story password', { exact: true }).check();
      await f.getByLabel('Password', { exact: true }).fill(PASSWORD); await f.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
      await f.getByRole('button', { name: 'Create story' }).click();
      await expect(f.getByRole('alert')).toBeVisible(); await expect(storyCard(p, title)).toHaveCount(0);
      await f.getByLabel('Protagonist password').fill(pw); await f.getByRole('button', { name: 'Create story' }).click();
      await expect(p.locator('.reader-title')).toHaveText(title); await inspectPlayer(p, name, look);
      const before = (await requests(p)).length;
      await button(p, 'Begin the story').click(); await finishReply(p);
      await expect.poll(async () => (await requests(p)).length).toBeGreaterThan(before);
      const first = (await requests(p))[before]!;
      expect(first.messages[0]?.content).toContain(look); expect(JSON.stringify(first)).not.toContain(pw);
      await openLibrary(p); await createStory(p, { title: `No attachment ${Date.now()}` }); await inspectPlayer(p, null);

      await openLibrary(p);
      const zipped = platform === 'desktop';
      await p.getByTestId('import-drop').locator('input[type=file]').setInputFiles(zipped ? join('public','story-authoring','example-package.zip') : jsonFile);
      const d = p.getByRole('dialog', { name: zipped ? 'Import story package' : 'Import stories', exact: true });
      await expect(d.getByTestId('package-summary')).toBeVisible();
      const importedTitle = await d.getByTestId('package-title').innerText();
      // Earlier tests on this server may have imported the same example package already.
      const existing = await storyCard(p, importedTitle).count();
      await d.getByLabel('Use my saved protagonist').check();
      await d.getByLabel('Story password', { exact: true }).check();
      await d.getByLabel('Password', { exact: true }).fill(PASSWORD); await d.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
      await d.getByLabel('Protagonist password').fill('incorrect fixture password'); await d.getByRole('button', { name: 'Import and protect' }).click();
      await expect(d.getByRole('alert')).toBeVisible(); await expect(storyCard(p, importedTitle)).toHaveCount(existing);
      await d.getByLabel('Protagonist password').fill(pw); await d.getByRole('button', { name: 'Import and protect' }).click();
      await d.getByTestId('import-done').click(); await unlockStory(p, importedTitle); await inspectPlayer(p, name, look);

      await showCard(p); await card(p).getByRole('button', { name: /^Edit/ }).click();
      const ed = p.getByRole('dialog', { name: 'Edit saved protagonist' });
      await ed.getByLabel('Password', { exact: true }).fill(pw); await ed.getByRole('button', { name: 'Unlock' }).click();
      await expect(ed.getByLabel('Protagonist name')).toHaveValue(name);
      await ed.getByLabel('Protagonist name').fill('Changed template'); await ed.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(ed).toHaveCount(0);
      await expect.poll(async () => (await scanServer(p, [])).files.some(f => f.includes('saved-protagonist'))).toBe(true);
      expect((await scanServer(p, [name, look, pw])).found).toEqual({}); expect((await scanBrowser(p, [name, look, pw])).hits).toEqual([]);
      await card(p).getByRole('button', { name: /^Remove/ }).click(); await p.getByRole('dialog', { name: 'Remove saved protagonist' }).getByRole('button', { name: 'Remove' }).click();
      await expect(card(p)).toContainText('Not set');
      await expect.poll(async () => (await (await p.request.get('/api/saved-protagonist')).json()).envelope).toBeNull();
      await p.reload(); await connect(p); await unlockStory(p, importedTitle); await inspectPlayer(p, name, look);
    } finally { await ctx.close(); }
  });
}

test('import reconciles conflicting story protagonist into per-story notes without modifying saved protagonist', async ({ browser }) => {
  test.setTimeout(120_000);
  const ctx = await browser.newContext({ baseURL: APP, viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const p = await ctx.newPage(); p.setDefaultTimeout(15_000);
  const savedName = uniqueMarker('SAVEDHERO');
  const savedLook = uniqueMarker('SILVERHAIR');
  const savedNotes = 'Likes quiet tea houses.';
  const storyTitle = `Overlord Reconcile ${Date.now()}`;
  const conflictSeed = {
    format: 'sillynexus.story', version: 2,
    story: {
      title: storyTitle,
      premise: 'Arrival near Carne Village.',
      opening: 'Midnight bells echo.',
      cast: [{
        name: 'Alex',
        role: 'Uncounted Level 1 Anomaly',
        appearance: 'Borrowed dark traveller cloak.',
        personality: 'Wary and tactical.',
        notes: 'Arrived outside Carne Village at midnight.',
        isPlayer: true,
      }],
    },
  };
  const jsonFile = { name: 'conflict.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(conflictSeed)) };
  try {
    await signIn(p); await connect(p); await showCard(p);
    await card(p).getByRole('button', { name: /^Set up/ }).click();
    const setup = p.getByRole('dialog', { name: 'Set up saved protagonist' });
    await setup.getByLabel('Protagonist name', { exact: true }).fill(savedName);
    await setup.getByLabel('Appearance (optional)', { exact: true }).fill(savedLook);
    await setup.getByLabel('Notes (optional)', { exact: true }).fill(savedNotes);
    await setup.getByLabel('Password', { exact: true }).fill(pw);
    await setup.getByLabel('Confirm password', { exact: true }).fill(pw);
    await setup.getByRole('button', { name: 'Encrypt and save' }).click();
    await expect(setup).toHaveCount(0);

    await p.getByTestId('import-drop').locator('input[type=file]').setInputFiles(jsonFile);
    const d = p.getByRole('dialog', { name: 'Import stories', exact: true });
    await d.getByLabel('Use my saved protagonist').check();
    await expect(d.getByTestId('protagonist-reconcile')).toBeVisible();
    await d.getByLabel('Protagonist password').fill(pw);
    await d.getByTestId('protagonist-reconcile-unlock').click();
    const ed = d.getByTestId('protagonist-reconcile-editor');
    await expect(ed).toBeVisible({ timeout: 15_000 });
    await expect(ed.getByLabel('Reconciled Name', { exact: true })).toHaveValue(savedName);
    await expect(ed.getByLabel('Reconciled Role', { exact: true })).toHaveValue('Uncounted Level 1 Anomaly');
    await expect(ed.getByLabel('Reconciled Appearance', { exact: true })).toHaveValue(savedLook);
    const notesBox = ed.getByLabel('Reconciled Notes', { exact: true });
    await expect(notesBox).toHaveValue(/\[Story original protagonist\]/);
    await expect(notesBox).toHaveValue(/Original name: Alex/);
    await expect(notesBox).toHaveValue(/Original appearance: Borrowed dark traveller cloak\./);
    await notesBox.fill(`${await notesBox.inputValue()}\nPer-story only footnote.`);

    await d.getByRole('button', { name: 'Import story', exact: true }).click();
    await d.getByTestId('import-done').click();

    await p.getByTestId('local-story-list').locator('li').filter({ hasText: storyTitle }).getByRole('button', { name: 'Open', exact: true }).click();
    await expect(p.locator('.reader-title')).toHaveText(storyTitle);
    await openSettings(p);
    await p.getByRole('tab', { name: 'Overview', exact: true }).click();
    await p.locator('summary').filter({ hasText: 'Protagonist & cast' }).click();
    const cast = p.getByRole('complementary', { name: 'Cast' });
    const player = cast.locator('details.sheet').filter({ has: p.getByText(savedName, { exact: true }) });
    await player.locator(':scope > summary').click();
    await expect(player.getByLabel('Name', { exact: true })).toHaveValue(savedName);
    await expect(player.getByRole('textbox', { name: 'Role', exact: true })).toHaveValue('Uncounted Level 1 Anomaly');
    await expect(player.getByRole('textbox', { name: 'Appearance', exact: true })).toHaveValue(savedLook);
    const storyNotesVal = await player.getByRole('textbox', { name: 'Notes', exact: true }).inputValue();
    expect(storyNotesVal).toContain('Original name: Alex');
    expect(storyNotesVal).toContain('Per-story only footnote.');
    await closeSettings(p);

    // The same choice applies to every file of a bulk import.
    await openLibrary(p);
    const many = ['North', 'South'].map((x) => `${x} ${storyTitle}`);
    await p.getByTestId('import-drop').locator('input[type=file]').setInputFiles(many.map((title) => ({ ...jsonFile, name: `${title}.json`,
      buffer: Buffer.from(JSON.stringify({ ...conflictSeed, story: { ...conflictSeed.story, title } })) })));
    const bulk = p.getByRole('dialog', { name: 'Import several stories', exact: true });
    await bulk.getByLabel('Use my saved protagonist').check();
    await expect(bulk.getByTestId('protagonist-reconcile')).toContainText('2 stories already define their own protagonist');
    await bulk.getByLabel('Protagonist password').fill('incorrect fixture password');
    await bulk.getByRole('button', { name: 'Import 2 stories', exact: true }).click();
    await expect(bulk.getByRole('alert')).toBeVisible({ timeout: 15_000 });
    await bulk.getByLabel('Protagonist password').fill(pw);
    await bulk.getByRole('button', { name: 'Import 2 stories', exact: true }).click();
    await expect(bulk.getByTestId('bulk-result')).toContainText('Imported 2 stories.', { timeout: 30_000 });
    await bulk.getByRole('button', { name: 'Done', exact: true }).click();
    await p.getByTestId('local-story-list').locator('li').filter({ hasText: many[1] }).getByRole('button', { name: 'Open', exact: true }).click();
    await inspectPlayer(p, savedName, savedLook);

    // Saved server protagonist must remain completely untouched.
    await showCard(p);
    await card(p).getByRole('button', { name: /^Edit/ }).click();
    const editSaved = p.getByRole('dialog', { name: 'Edit saved protagonist' });
    await editSaved.getByLabel('Password', { exact: true }).fill(pw);
    await editSaved.getByRole('button', { name: 'Unlock' }).click();
    await expect(editSaved.getByRole('textbox', { name: 'Notes (optional)', exact: true })).toHaveValue(savedNotes, { timeout: 15_000 });
    await editSaved.getByRole('button', { name: 'Cancel' }).click();
    await card(p).getByRole('button', { name: /^Remove/ }).click();
    await p.getByRole('dialog', { name: 'Remove saved protagonist' }).getByRole('button', { name: 'Remove' }).click();
  } finally {
    await ctx.close();
  }
});
