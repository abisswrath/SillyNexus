import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { closeSettings, connect, finishReply, openSettings, PASSWORD, PROVIDER, requests, signIn } from './support.ts';

async function inspectNext(page: Page) {
  await page.getByRole('tab', { name: 'Overview', exact: true }).click();
  await page.getByRole('button', { name: /Inspect request/ }).click();
  const region = page.getByRole('region', { name: 'Character context' });
  await expect(region).toBeVisible();
  return region;
}

test('v3 package: review writing, filter sheet fields, prepare an arrival and reuse its profile once', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  await connect(page);
  await page.getByTestId('lab-file').setInputFiles(join('public', 'story-authoring', 'example-package.zip'));
  const dialog = page.getByRole('dialog', { name: /^Import stor/ });
  await dialog.locator('summary').filter({ hasText: 'Writing & packs' }).click();
  const system = dialog.getByLabel(/^System prompt/);
  const voice = dialog.getByLabel(/^Storyteller prompt/);
  await expect(system).toHaveValue(/harbor's routines/);
  await dialog.getByRole('button', { name: 'Use app defaults' }).click();
  await expect(system).not.toHaveValue(/harbor's routines/);
  await dialog.getByRole('button', { name: 'Reset to package' }).click();
  await expect(system).toHaveValue(/harbor's routines/);
  await voice.fill('A quiet voice. One precise sensory detail.');
  await dialog.getByRole('button', { name: 'Import into lab', exact: true }).click();
  await dialog.getByTestId('import-done').click();
  await page.getByTestId('lab-card').filter({ hasText: 'Marrow Quay' }).getByRole('button', { name: 'Open', exact: true }).click();

  await openSettings(page, 'Systems');
  const sheets = page.getByTestId('character-sheets-settings');
  await sheets.locator(':scope > summary').click();
  await sheets.getByRole('radio', { name: 'Only when I ask' }).check();
  await sheets.getByRole('button', { name: /^Open sheets/ }).click();
  await page.getByRole('button', { name: /Wren.*Protagonist/ }).click();
  await page.locator('summary').filter({ hasText: 'Sheet options' }).click();
  await page.locator('summary').filter({ hasText: 'Sheet context' }).click();
  await page.getByRole('button', { name: 'Add section rule' }).click();
  const rule = page.getByRole('group', { name: 'Rule 3', exact: true });
  await rule.getByRole('combobox', { name: 'Section', exact: true }).fill('Inventory');
  await rule.getByRole('combobox', { name: 'Send', exact: true }).selectOption('keyword');
  await rule.getByLabel(/^Trigger keywords/).fill('backpack');
  await page.keyboard.press('Escape');
  await openSettings(page);
  await page.getByRole('tab', { name: 'Overview', exact: true }).click();
  await page.locator('summary').filter({ hasText: 'Protagonist & cast' }).click();
  await page.getByRole('button', { name: 'Add character', exact: true }).click();
  await page.locator('details.sheet > summary').filter({ hasText: 'New character' }).click();
  const character = page.locator('details.sheet[open]');
  await character.getByLabel('Name', { exact: true }).fill('Celina Rios');
  await character.getByLabel('Notes', { exact: true }).fill('PRIVATE_OLD_CLOCK');
  await character.locator('summary').filter({ hasText: 'Context for the narrator' }).click();
  await character.locator('summary').filter({ hasText: 'Advanced' }).click();
  await character.getByLabel(/^Compact identity/).fill('Keeper of the east gate.');
  await character.getByLabel(/^Also called/).fill('the rook\nLady R');
  await character.locator('summary').filter({ hasText: 'Fields' }).click();
  await character.getByRole('combobox', { name: 'Notes: send', exact: true }).selectOption('never');
  await character.getByRole('button', { name: 'Add custom field' }).click();
  await character.getByLabel('Label', { exact: true }).fill('Voice');
  await character.getByRole('group', { name: 'Custom field 1' }).getByRole('textbox', { name: /^Text/ }).fill('The gate opens only once.');
  await closeSettings(page);

  const draft = page.locator('#draft');
  await draft.fill('Ask Lady R.');
  await openSettings(page);
  const report = await inspectNext(page);
  await report.locator('summary').click();
  await expect(report.getByRole('listitem').filter({ hasText: 'Celina Rios' })).toContainText('New reference');
  await page.keyboard.press('Escape');
  await expect(draft).toHaveValue('Ask Lady R.');

  await page.request.post(`${PROVIDER}/__test/reset`);
  for (const [input, answer] of [
    ['Listen at the gate.', 'Only rain.\n\n<notes>Now: dusk\nPrepare: Celina Rios</notes>'],
    ['Stay still.', 'The wind rises.'],
    ['I ask the rook.', 'The lock clicks.'],
    ['I open my backpack.', 'A brass ring shines.'],
  ] as const) {
    await page.request.post(`${PROVIDER}/__test/say`, { data: answer, headers: { 'content-type': 'text/plain' } });
    await draft.fill(input);
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await finishReply(page);
    await expect(page.locator('.turn .prose').last()).toContainText(answer.split('\n')[0]!);
  }
  await expect(page.locator('.narrative')).not.toContainText('Prepare:');
  const calls = await requests(page);
  expect(calls).toHaveLength(4);
  const systems = calls.map((body) => body.messages[0]!.content);
  expect(new Set(systems).size).toBe(1);
  for (const text of ["harbor's routines", 'A quiet voice.', 'Protagonist control:', '## Narrator guide', 'Keeper of the east gate.']) {
    expect(systems[0]).toContain(text);
  }
  expect(JSON.stringify(calls)).not.toContain('PRIVATE_OLD_CLOCK');
  const tails = calls.map((body) => String(body.messages.at(-1)!.content));
  expect(tails.map((t) => t.includes('Possible next appearance'))).toEqual([false, true, false, false]);
  expect(tails.map((t) => t.includes('Brass key on a cord'))).toEqual([false, false, false, true]);
  expect(tails.map((t) => t.includes('The gate opens only once.'))).toEqual([false, true, true, false]);
  expect(JSON.stringify(calls.at(-1)!.messages).match(/The gate opens only once/g)).toHaveLength(1);
});

test.describe('phone authoring', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('a new storyline preserves the roster, independent sheet delivery, local rule and preparation limit', async ({ page }) => {
    await signIn(page);
    await page.getByRole('button', { name: 'Create Storyline', exact: true }).click();
    await page.getByLabel('Storyline Title *').fill('West of Ember Gate');
    const language = page.getByRole('combobox', { name: 'Language', exact: true });
    await language.selectOption({ label: 'Spanish' });
    await expect(page.getByLabel(/^Story language/)).toHaveValue('Spanish');
    await language.selectOption({ label: 'English' });
    await page.getByPlaceholder(/Describe where/).fill('On the water.');
    await page.getByPlaceholder(/Write the opening scene/).fill('A skiff is waiting.');
    await page.getByRole('tab', { name: /^Casts/ }).click();
    await page.getByRole('button', { name: /Add custom character/ }).click();
    const character = page.locator('details.sheet[open]');
    await character.getByLabel('Name', { exact: true }).fill('Ada Vale');
    await character.getByLabel('Personality', { exact: true }).fill('Terse as the tide.');
    await character.getByRole('button', { name: 'Add character sheet' }).click();
    const starting = page.getByRole('dialog', { name: 'Starting character sheet' });
    await starting.getByRole('button', { name: 'Add vital' }).click();
    await starting.getByLabel('Name', { exact: true }).fill('Time');
    await starting.getByLabel('Value', { exact: true }).fill('10');
    await starting.getByRole('button', { name: 'Save', exact: true }).click();
    await character.locator('summary').filter({ hasText: 'Starting sheet options' }).click();
    await character.getByRole('combobox', { name: 'Send sheet to the narrator' }).selectOption('always');
    await character.locator('summary').filter({ hasText: 'Context for the narrator' }).click();
    await character.locator('summary').filter({ hasText: 'Advanced' }).click();
    await character.getByLabel(/^Compact identity/).fill('Knows the river.');
    await character.getByLabel(/^Also called/).fill('the ferrymaster');
    await character.getByRole('combobox', { name: 'Delivery', exact: true }).selectOption('temporary');
    expect(await character.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);

    await page.getByRole('tab', { name: 'Advanced', exact: true }).click();
    await page.locator('summary').filter({ hasText: 'Dynamic Cast settings' }).click();
    const prepare = page.getByRole('switch', { name: 'Prepare characters with notes' });
    const limit = page.getByRole('slider', { name: /^Characters prepared per turn/ });
    await expect(prepare).toBeChecked();
    await prepare.uncheck();
    await expect(limit).toBeDisabled();
    await prepare.check();
    await limit.press('Home');
    await limit.press('ArrowRight');
    await expect(limit).toHaveValue('1');
    await page.getByRole('switch', { name: /^Enable Local Rules/ }).check();
    await page.locator('summary').filter({ hasText: 'Local rules' }).click();
    await page.getByRole('button', { name: 'Add local rule' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Ferry');
    await page.getByLabel(/^Rule text/).fill('The ferry stops after midnight.');
    await page.getByRole('tab', { name: 'Save', exact: true }).click();
    await expect(page.getByText(/Dynamic Cast selects/)).toBeVisible();
    // A synced passwordless story would populate the next device before its protected library loads.
    await page.getByText('Story password', { exact: true }).click();
    await expect(page.getByRole('radio', { name: 'Story password' })).toBeChecked();
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: /Save & Play Storyline/ }).first().click();
    await page.getByRole('button', { name: /Opening 1/ }).click();
    await expect(page.locator('.turn .prose').first()).toContainText('A skiff is waiting.');
    await openSettings(page);
    await page.getByRole('tab', { name: 'Packs', exact: true }).click();
    await page.locator('summary').filter({ hasText: 'Dynamic Cast settings' }).click();
    await expect(limit).toHaveValue('1');
    await inspectNext(page);
    const body = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'Full JSON body' }) }).first();
    await expect(body).toContainText('Knows the river.');
    await expect(body).toContainText('Time: 10');
    await expect(body).toContainText('The ferry stops after midnight.');
    await expect(body).not.toContainText('Terse as the tide.');
  });
});
