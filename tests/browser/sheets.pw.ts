import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { ChatBody, Mechanics, Story, ToolCall } from '../../src/core/types.ts';
import { diceLine } from '../../src/core/mechanics/dice.ts';
import { createSheet, defaultMechanics } from '../../src/core/mechanics/index.ts';
import { APP, closeSettings, connect, expectSaved, finishReply, openMechanicalOutcomes, openSettings, PROVIDER, requests, signIn } from './support.ts';

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
const turn = (p: Page, n: number) => p.getByRole('article', { name: `Turn ${n}`, exact: true });
const labCard = (p: Page, title: string) => p.getByTestId('lab-card').filter({ hasText: title }).getByRole('button', { name: 'Open', exact: true });
const call = (id: string, name: string, args: object): ToolCall => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const moth = () => call('moth', 'create_sheet', { name: 'Mist moth', kind: 'monster', aliases: ['Lampwing'],
  stats: [{ name: 'HP', value: 4, max: 7 }], items: [{ name: 'Ribbon', qty: 2 }], abilities: [{ name: 'Flutter', text: 'Distract a watcher.' }] });
const list = (p: Page) => p.getByRole('dialog', { name: 'Sheets', exact: true });
const rosterRow = (p: Page, name: string) => list(p).locator('.mech-roster-row').filter({ has: p.getByText(name, { exact: true }) });
const quick = async (p: Page, name: string) => { await button(p, 'Quick commands').click(); await button(p, name).click(); };
const close = async (p: Page, panel: string) => { await button(p, `Close ${panel}`).click(); };

async function campaign(p: Page, info: TestInfo, tag: string, authored = false) {
  const title = `Sheet trial ${tag} ${info.repeatEachIndex}-${info.retry}-${Date.now().toString(36)}`;
  await signIn(p);
  await connect(p);
  const story = { title, premise: 'Ada studies a cabinet of brass instruments.', play: { model: 'synthetic-cheap', media: { enabled: false } },
    cast: [{ name: 'Ada', isPlayer: true, present: true }],
    ...(authored ? { openings: [{ title: 'The cabinet', narration: 'A brass compass turns.' }, { title: 'The window', narration: 'Clouds split above the roof.' }] } : {}) };
  await p.getByTestId('lab-file').setInputFiles({ name: 'cabinet.story.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'sillynexus.story', version: 2, story })) });
  const dialog = p.getByRole('dialog', { name: 'Import stories', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Import into lab', exact: true }).click();
  await dialog.getByTestId('import-done').click();
  await labCard(p, title).click();
  await expect(p.locator('.reader-title')).toHaveText(title, { timeout: 25_000 });
  const labs = await (await p.request.get('/api/lab')).json() as { stories: Array<{ title: string; id: string }> };
  const id = labs.stories.find((s) => s.title === title)!.id;
  expect((await p.request.post(`${PROVIDER}/__test/reset`)).ok()).toBe(true);
  return {
    id,
    stored: async () => {
      await expectSaved(p);
      const r = await p.request.get(`/api/lab/${id}`);
      expect(r.ok()).toBe(true);
      return (await r.json() as { story: Story }).story;
    },
    reopen: async () => {
      await expectSaved(p);
      await p.reload();
      await connect(p);
      await labCard(p, title).click();
      await expect(p.locator('.reader-title')).toHaveText(title, { timeout: 25_000 });
    },
  };
}
async function seedMarket(p: Page, id: string, stock = 2) {
  const path = `/api/lab/${id}`, file = await (await p.request.get(path)).json() as { story: Story; updatedAt: number };
  const ok = (m: Mechanics | string) => { if (typeof m === 'string') throw Error(m); return m; };
  let m = defaultMechanics();
  Object.assign(m.settings, { enabled: true, functions: true, currency: 'Marks' });
  m = ok(createSheet(m, { name: 'Ada', kind: 'protagonist', stats: [{ name: 'Marks', value: 6 }], items: [{ name: 'Ferry pin', qty: 1 }] }, file.story.cast));
  m = ok(createSheet(m, { name: 'Bellmaker', kind: 'npc', stats: [{ name: 'Marks', value: 8 }], items: [{ name: 'Wick oil', qty: stock }] }));
  const put = await p.request.put(path, { headers: { Origin: APP }, data: { base: file.updatedAt, story: { ...file.story, mechanics: m } } });
  expect(put.ok()).toBe(true);
}
async function proseNext(p: Page, content: string) {
  expect((await p.request.post(`${PROVIDER}/__test/tool-reply`, { data: { content, tool_calls: [] } })).ok()).toBe(true);
}
const wick = { op: 'buy', sheet: 'Ada', from: 'Bellmaker', name: 'Wick oil', price: 5 };
const opposite = { op: 'sell', sheet: 'Bellmaker', to: 'Ada', name: 'Wick oil', price: 5 };
const sheetEdit = (id: string, ...ops: object[]) => call(id, 'edit_sheets', { ops });

async function configure(p: Page, mode: 'Off' | 'Sheets only' | 'Sheets + DM functions', more?: () => Promise<void>) {
  await openSettings(p);
  await p.getByRole('tab', { name: 'Overview', exact: true }).click();
  await p.locator('summary').filter({ hasText: 'Sheets & dice' }).click();
  // The radio is visually hidden inside its label, so click the label as a player would.
  const group = p.getByRole('group', { name: 'Story mechanics', exact: true });
  await group.locator('label').filter({ has: p.getByRole('radio', { name: mode, exact: true }) }).click();
  await expect(group.getByRole('radio', { name: mode, exact: true })).toBeChecked();
  await more?.();
  await closeSettings(p);
}
async function queue(p: Page, ...calls: ToolCall[]) {
  const r = await p.request.post(`${PROVIDER}/__test/tool-reply`, { data: { content: 'Provisional commentary; do not commit this.', tool_calls: calls } });
  expect(r.ok()).toBe(true);
}
async function send(p: Page, text: string) {
  const count = await p.locator('article.turn:not(.pending-turn)').count();
  await p.locator('#draft').fill(text);
  await button(p, 'Send message').click();
  await expect(p.locator('article.turn:not(.pending-turn)')).toHaveCount(count + 1, { timeout: 25_000 });
  await finishReply(p);
}
async function attach(p: Page, check: string, notation = '2d6+1', target = '6') {
  await button(p, 'Roll dice').click();
  await p.getByLabel('Check', { exact: true }).fill(check);
  await p.getByLabel('Dice notation', { exact: true }).fill(notation);
  await p.getByLabel(/^Target \(/).fill(target);
  await button(p, 'Roll & attach').click();
  await expect(button(p, `Remove roll: ${check}`)).toBeVisible();
}
async function bodiesShown(p: Page) {
  await quick(p, 'Inspect request');
  const rounds = p.getByRole('dialog', { name: 'Request inspector' }).locator('.round');
  // The inspector loads on demand: wait for its rounds before reading them.
  await expect(rounds.first()).toBeAttached();
  const actual: ChatBody[] = [];
  for (const r of await rounds.all()) {
    if (await r.getAttribute('open') === null) await r.locator(':scope > summary').click();
    const body = r.locator('details').filter({ has: p.getByText('Body as sent', { exact: true }) }).last();
    await body.locator('summary').click();
    actual.push(JSON.parse(await body.locator('pre').innerText()) as ChatBody);
  }
  return actual;
}
test.use({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 }, actionTimeout: 20_000 });

test('recovers an omitted reward on the following turn after lengthy reasoning, exactly once', async ({ page: p }, info) => {
  const { id, reopen, stored } = await campaign(p, info, 'late-reward');
  await seedMarket(p, id); await reopen();
  const receiptBefore = 'Ada finds two brass tokens in the drawer and pockets them.';
  await proseNext(p, receiptBefore); await send(p, 'Look inside the drawer.');
  const inventory = (s: Story) => s.mechanics!.sheets.find(sheet => sheet.name === 'Ada')!.items;
  expect(inventory(await stored()).some(item => item.name === 'Brass token')).toBe(false);
  const reasoning = Array.from({ length: 1400 }, (_, i) => `Step ${i}: the earlier discovery is established; check item #${i + 1} so the two brass tokens are added once. `).join('');
  const op = { op: 'add_item', sheet: 'Ada', name: 'Brass token', qty: 2, source: 'loot' };
  const r = await p.request.post(`${PROVIDER}/__test/tool-reply`, { data: { content: '', reasoning, tool_calls: [sheetEdit('record-once', op)] } });
  expect(r.ok()).toBe(true);
  const last = 'The drawer closes. The bell downstairs rings.';
  await proseNext(p, last); await send(p, 'Close the drawer.');
  const after = await stored();
  expect(after.turns.map(t => t.narration)).toEqual([receiptBefore, last]);
  expect(inventory(after).find(item => item.name === 'Brass token')?.qty).toBe(2);
  expect(after.turns[0]!.receipts ?? []).toHaveLength(0);
  expect(after.turns[1]!.receipts?.filter(x => x.ok)).toHaveLength(1);
  const wire = await requests(p);
  expect(wire).toHaveLength(3);
  expect(wire[1]!.messages[0]!.content).toMatch(/outstanding change/);
  expect(wire[2]!.messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'record-once' });
});

for (const mode of ['desktop commit', 'mobile stop'] as const) {
  test(`function streams: names, reasoning and prose before completion (${mode})`, async ({ page: p }, info) => {
    const stop = mode === 'mobile stop';
    if (stop) await p.setViewportSize({ width: 390, height: 844 });
    const { id, stored, reopen } = await campaign(p, info, mode);
    await configure(p, 'Sheets + DM functions');
    await expectSaved(p);
    const input = 'Record the clockwork marten.';
    const draft = 'Ada listens for a second tick.';
    const start = 'A brass paw moves across the dial.';
    const ending = ' The clockwork marten folds its paws beside the bell.';
    const final = `${start} A spring ticks twice against the glass.${ending}`;
    const firstReason = 'Check the instrument.';
    const lastReason = 'Read the returned result.';
    const control = async (action: string) => expect((await p.request.post(`${PROVIDER}/__test/${action}`)).ok()).toBe(true);
    const fromDisk = async () => {
      const r = await p.request.get(`/api/lab/${id}`);
      expect(r.ok()).toBe(true);
      return (await r.json() as { story: Story }).story;
    };
    const reply = async (content: string, reasoning: string, ...tool_calls: ToolCall[]) =>
      expect((await p.request.post(`${PROVIDER}/__test/tool-reply`, { data: { content, reasoning, tool_calls } })).ok()).toBe(true);
    const pending = p.locator('.pending-turn');
    try {
      await reply(draft, firstReason, call('fixture-wire-id', 'create_sheet', { name: 'Clockwork marten', kind: 'creature' }));
      await reply(final, lastReason);
      await control('gate-tool'); await control('gate');
      await p.locator('#draft').fill(input); await button(p, 'Send message').click();
      await expect(pending.locator('.prose')).toContainText(draft);
      const reasoning = pending.locator('.reasoning');
      if (await reasoning.getAttribute('open') === null) await reasoning.locator('summary').click();
      await expect(reasoning.locator('.reasoning-body')).toBeVisible();
      await expect(reasoning).toContainText(firstReason);
      const outcomes = pending.getByLabel('Mechanical outcomes', { exact: true });
      const toggle = outcomes.locator(':scope > summary');
      const activity = outcomes.getByLabel('Function activity');
      await expect(outcomes).toHaveJSProperty('open', false);
      await expect(toggle).toContainText('Sheet creation'); // The live call is still discoverable without showing any results.
      await expect(pending.locator('.reasoning + details[aria-label="Mechanical outcomes"] + .prose')).toBeVisible();
      await expect(activity).toBeHidden();
      if (stop) await toggle.click(); else await toggle.press('Enter');
      await expect(activity.getByText(/Calling function: Sheet creation/)).toBeVisible();
      await expect(reasoning.locator('.reasoning-body')).toBeVisible();
      await expect(activity).not.toContainText('fixture-wire-id');
      expect(await requests(p)).toHaveLength(1);
      const untouched = await fromDisk();
      expect(untouched.turns).toHaveLength(0); expect(untouched.mechanics!.sheets).toHaveLength(0);

      if (stop) await toggle.click();
      await control('release-tool');
      await expect(pending.locator('.prose')).toContainText(start);
      await expect(pending.locator('.prose')).not.toContainText(draft);
      await expect(pending.locator('.prose')).not.toContainText(ending.trim());
      await expect(reasoning).toContainText(firstReason);
      await expect(reasoning).toContainText(lastReason);
      await expect(outcomes).toHaveJSProperty('open', !stop);
      if (stop) {
        await expect(activity).toBeHidden();
        await toggle.click();
      }
      await expect(activity.getByText('Created Clockwork marten', { exact: true })).toBeVisible();
      await expect(button(p, 'Stop request')).toBeVisible();
      const wire = await requests(p);
      expect(wire).toHaveLength(2);
      expect(wire[0]!.stream).toBe(true);
      expect(wire[1]!.tools).toEqual(wire[0]!.tools);
      expect(wire[1]!.messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'fixture-wire-id' });
      const staged = await fromDisk();
      expect(staged.turns).toHaveLength(0); expect(staged.mechanics!.sheets).toHaveLength(0);
      await pending.screenshot({ path: info.outputPath('live-function-round.png'), animations: 'disabled' });
      await toggle.click();
      await expect(activity).toBeHidden();
      await expect(pending.locator('.prose')).toBeVisible();
      await pending.screenshot({ path: info.outputPath('collapsed-function-round.png'), animations: 'disabled' });
      if (stop) await button(p, 'Stop request').click();
      await control('release');
      await expect(pending).toHaveCount(0);
      if (stop) await expect(p.locator('#draft')).toHaveValue(input);
      const saved = await stored();
      expect(saved.turns).toHaveLength(stop ? 0 : 1);
      expect(saved.mechanics!.sheets).toHaveLength(stop ? 0 : 1);
      await reopen();
      if (!stop) {
        await expect(turn(p, 1).locator('.prose')).toHaveText(final);
        const savedPanel = turn(p, 1).getByLabel('Mechanical outcomes', { exact: true });
        await expect(savedPanel).toHaveJSProperty('open', false);
        await expect(savedPanel.getByText('Created Clockwork marten', { exact: true })).toBeHidden();
        await expect(turn(p, 1).locator('.reasoning + details[aria-label="Mechanical outcomes"] + .prose')).toBeVisible();
        await openMechanicalOutcomes(turn(p, 1));
        await expect(savedPanel.getByText('Created Clockwork marten', { exact: true })).toBeVisible();
        const extension = 'Ada winds the mechanism and counts the teeth. The little brass tail twitches once.';
        await reply(extension, 'Watch the tail.'); await control('gate');
        await turn(p, 1).getByRole('button', { name: 'Extend', exact: true }).click();
        await expect(pending.locator('.prose')).toContainText(final);
        await expect(pending.locator('.prose')).toContainText('Ada winds the mechanism');
        await expect(pending.locator('.prose')).not.toContainText('twitches once.');
        await button(p, 'Stop request').click(); await control('release');
        await expect(turn(p, 1).locator('.prose')).toHaveText(final);
      } else {
        await expect(p.locator('.turn')).toHaveCount(0);
      }
      expect(await requests(p)).toHaveLength(stop ? 2 : 3);
    } finally {
      await control('release-tool'); await control('release');
    }
  });
}

test('function streams: Continue keeps the finished preview on screen while the visual picker is pending', async ({ page: p }, info) => {
  const { stored } = await campaign(p, info, 'preview during visuals', true);
  await configure(p, 'Sheets + DM functions');
  await openSettings(p);
  await p.getByRole('tab', { name: 'Visuals', exact: true }).click();
  await p.getByRole('switch', { name: 'AI media picker', exact: true }).check();
  await closeSettings(p);
  await button(p, 'The cabinet').click();
  const final = 'The clock strikes three, and every brass needle turns north. Ada puts the key back in the drawer.';
  await proseNext(p, final);
  let releaseMedia!: () => void;
  const hold = new Promise<void>(resolve => { releaseMedia = resolve; });
  let mediaSeen = false;
  await p.route('**/api/generate', async route => {
    const body: ChatBody = route.request().postDataJSON().body;
    if (!body.tools?.length) { mediaSeen = true; await hold; }
    await route.continue();
  });
  const control = (action: string) => p.request.post(`${PROVIDER}/__test/${action}`);
  const draft = 'A separate direction for later.';
  const pending = p.locator('.pending-turn');
  try {
    await control('gate');
    await p.locator('#draft').fill(draft); await button(p, 'Continue').click();
    await expect(pending.locator('.prose')).toContainText('The clock strikes three');
    await expect(pending.locator('.prose')).not.toContainText('back in the drawer.');
    await control('release');
    await expect.poll(() => mediaSeen).toBe(true);
    await expect(pending.locator('.prose')).toHaveText(final);
    await expect(pending.locator('.reasoning')).toContainText('Synthetic provider reasoning');
    await expect(p.locator('.turn:not(.pending-turn)')).toHaveCount(1);
    releaseMedia();
    await expect(pending).toHaveCount(0);
    const s = await stored();
    expect(s.turns[1]).toMatchObject({ kind: 'continue', narration: final, media: { status: 'selected' } });
    await expect(p.locator('#draft')).toHaveValue(draft);
    expect((await requests(p)).map(body => !!body.tools?.length)).toEqual([true, false]);
  } finally { releaseMedia(); await control('release'); }
});

test('off leaves the body unchanged; an authored opening is free until its first model extension', async ({ page: p }, info) => {
  test.slow();
  const { stored } = await campaign(p, info, 'off', true);
  await button(p, 'The cabinet').click();
  await expect(turn(p, 1)).toContainText('Authored opening');
  expect(await requests(p)).toEqual([]);
  await expect(turn(p, 1).locator('.turn-metrics')).toHaveCount(0);
  await expect(button(p, 'Sheets')).toHaveCount(0);
  await expect(button(p, 'Roll dice')).toHaveCount(0);
  await p.locator('#draft').fill('Inspect the dial.');
  async function preview() {
    await quick(p, 'Inspect request');
    const raw = p.getByText('Full JSON body', { exact: true });
    await raw.click();
    const value = await raw.locator('..').locator('pre').innerText();
    await close(p, 'Request inspector');
    return value;
  }
  const withoutMechanics = await preview();
  await configure(p, 'Sheets only', async () => {
    await p.getByRole('textbox', { name: /^Campaign rules/ }).fill('Use the silver dial rule.');
  });
  await expect(button(p, 'Sheets')).toBeVisible();
  const sheetOnly = JSON.parse(await preview()) as ChatBody;
  expect(sheetOnly.tools).toBeUndefined();
  expect(sheetOnly.messages[0]!.content).toContain('Use the silver dial rule.');
  await configure(p, 'Off');
  expect(await preview()).toBe(withoutMechanics);
  await turn(p, 1).getByRole('button', { name: 'Extend', exact: true }).click();
  await expect(turn(p, 1).locator('.turn-metrics')).toBeVisible({ timeout: 20_000 });
  await finishReply(p);
  await expect(turn(p, 1)).toContainText('Authored opening');
  await expect(turn(p, 1).locator('.prose')).toContainText('A brass compass turns.');
  const first = (await stored()).turns[0]!;
  expect(first.source).toBe('author');
  expect(first.rounds).toHaveLength(1);
  expect(first.usage?.costUsd).not.toBeNull();
  await expect(p.locator('.reader .meter .m-last .m-v')).not.toHaveText('—');
  const wire = await requests(p);
  expect(wire).toHaveLength(1);
  expect(wire[0]).not.toHaveProperty('tools');
  expect(wire[0]).not.toHaveProperty('tool_choice');
  expect(JSON.stringify(wire[0])).not.toContain('silver dial rule');
  expect(await bodiesShown(p)).toEqual(wire);
  await expect(p.getByRole('row', { name: 'Model turns 1' })).toBeVisible();
});

test('a linked protagonist and a DM monster can be edited, archived and reopened from the phone reader', async ({ page: p }, info) => {
  test.slow();
  await p.setViewportSize({ width: 390, height: 844 });
  const { stored, reopen } = await campaign(p, info, 'roster');
  await configure(p, 'Sheets + DM functions');
  await button(p, 'Sheets').click();
  await button(p, 'New sheet').click();
  await p.getByRole('combobox', { name: 'Sheet kind', exact: true }).selectOption('protagonist');
  await expect(p.getByLabel('Sheet name', { exact: true })).toHaveValue('Ada');
  await button(p, 'Create sheet').click();
  await expect(list(p).getByRole('heading', { name: 'Ada', exact: true })).toBeVisible();
  await expect(list(p)).toContainText('Linked to Ada');
  await close(p, 'Sheets');
  await openSettings(p);
  await p.locator('summary').filter({ hasText: 'Protagonist & cast' }).click();
  await button(p, 'Add character').click();
  await p.getByText('New character', { exact: true }).click();
  await p.getByRole('complementary', { name: 'Cast' }).getByRole('textbox', { name: 'Name', exact: true }).fill('Bram');
  await button(p, 'Open linked sheet: Ada').click();
  await expect(list(p)).toContainText('Protagonist · Active');
  await close(p, 'Sheets');
  expect(await requests(p)).toHaveLength(0);
  await queue(p, moth());
  await send(p, 'A moth appears near the glass.');
  const t = turn(p, 1);
  await expect((await openMechanicalOutcomes(t)).getByText('Created Mist moth', { exact: true })).toBeVisible();
  await expect(t.locator('.prose')).not.toContainText('Provisional commentary');
  const created = await stored(), receipt = created.turns[0]!.receipts![0]!;
  expect(created.cast.map((c) => c.name)).toEqual(['Ada', 'Bram']);
  expect(created.mechanics!.sheets.find((s) => s.name === 'Mist moth')).toMatchObject({ castId: null, kind: 'monster', createdBy: 'dm' });
  expect((await requests(p)).at(-1)!.messages.at(-1)).toMatchObject({ role: 'tool', content: receipt.result });
  await button(p, 'Sheets').click();
  await rosterRow(p, 'Mist moth').click();
  await button(p, 'Edit stat: HP').click();
  await p.getByLabel('Stat value', { exact: true }).fill('6');
  await p.getByLabel('Sheet notes', { exact: true }).fill('Carries a blue bell.');
  await p.getByText('Name, aliases & cast link', { exact: true }).click();
  await p.getByRole('combobox', { name: 'Linked cast member', exact: true }).selectOption({ label: 'Bram' });
  await p.getByText('Name, aliases & cast link', { exact: true }).click();
  await expect(button(p, 'Edit stat: HP')).toContainText('6 / 7');
  await expect(p.getByRole('alert')).toHaveCount(0);
  await list(p).getByRole('heading', { name: 'Mist moth', exact: true }).scrollIntoViewIfNeeded();
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await p.screenshot({ path: info.outputPath('phone-monster-sheet.png'), animations: 'disabled' });
  await close(p, 'Sheets');
  await reopen();
  await button(p, 'Sheets').click();
  await rosterRow(p, 'Mist moth').click();
  await expect(p.getByLabel('Sheet notes')).toHaveValue('Carries a blue bell.');
  await expect(button(p, 'Edit stat: HP')).toContainText('6 / 7');
  await button(p, 'Remove from scene').click();
  await expect(list(p)).toContainText('Monster · Absent');
  await button(p, 'Archive sheet').click();
  await button(p, '‹ All sheets').click();
  await expect(list(p).getByRole('region', { name: 'Archived sheets' })).toContainText('Mist moth');
  expect((await stored()).cast.find((c) => c.name === 'Bram')!.present).toBe(false);
  await rosterRow(p, 'Mist moth').click();
  await button(p, 'Reactivate').click();
  await button(p, 'Delete sheet…').click();
  await button(p, 'Keep sheet').click();
  await close(p, 'Sheets');
  const refreshed = await stored();
  expect(refreshed.mechanics!.sheets[1]).toMatchObject({ status: 'active', notes: 'Carries a blue bell.' });
  expect(refreshed.cast.find((c) => c.name === 'Bram')!.present).toBe(true);
  expect(refreshed.turns[0]!.receipts).toEqual([receipt]);
  expect(await requests(p)).toHaveLength(2);
  await send(p, 'Read the bell markings.');
  expect((await requests(p)).at(-1)!.messages.at(-1)!.content).toContain('HP 6/7');
  expect((await requests(p)).at(-1)!.messages.at(-1)!.content).toContain('Carries a blue bell.');
});

test('create_sheet gives the designated protagonist a sheet; Erase keeps the request so it can be retried', async ({ page: p }, info) => {
  const { stored, reopen } = await campaign(p, info, 'first-player-sheet');
  await configure(p, 'Sheets + DM functions');
  const create = call('make-ada', 'create_sheet', { name: 'Ada', kind: 'protagonist', stats: [{ name: 'Focus', value: '4', max: 6 }] });
  const input = 'Give Ada a character sheet with 4 of 6 Focus.';
  await queue(p, create); await send(p, input);
  const wire = await requests(p);
  expect(wire).toHaveLength(2);
  expect(wire[0]!.tools?.filter(t => t.function.name === 'create_sheet')).toHaveLength(1);
  const created = await stored(), sheet = created.mechanics!.sheets[0]!;
  expect(sheet).toMatchObject({ name: 'Ada', kind: 'protagonist', castId: created.cast[0]!.id, createdBy: 'dm', stats: [{ name: 'Focus', value: 4, max: 6 }] });
  expect(wire[1]!.messages.at(-1)).toMatchObject({ role: 'tool', content: expect.stringContaining(sheet.id) });
  await reopen();
  await expect((await openMechanicalOutcomes(turn(p, 1))).getByText('Created Ada', { exact: true })).toBeVisible();
  await p.locator('#draft').fill('A different, unsent action.');
  p.once('dialog', d => d.accept());
  await button(p, 'Erase last message').click();
  await expect(turn(p, 1).locator('.you')).toHaveText(input);
  await expect(turn(p, 1).getByLabel('Mechanical outcomes')).toHaveCount(0);
  await expect(p.locator('#draft')).toHaveValue('A different, unsent action.');
  expect((await stored()).mechanics!.sheets).toHaveLength(0);
  expect(await requests(p)).toHaveLength(2);
  await queue(p, create);
  await button(p, 'More actions for turn 1').click();
  await turn(p, 1).getByRole('group', { name: 'Actions for your message in turn 1' }).getByRole('button', { name: 'Retry', exact: true }).click();
  await expect((await openMechanicalOutcomes(turn(p, 1))).getByText('Created Ada', { exact: true })).toBeVisible();
  await expect(p.locator('.pending-turn')).toHaveCount(0);
  await expect(p.locator('#draft')).toHaveValue('A different, unsent action.');
  expect((await stored()).mechanics!.sheets).toHaveLength(1);
  expect(await requests(p)).toHaveLength(4);
});

test('transfer, refused purchase and dice agree across the reader, wire, inspector and selected saved alternative', async ({ page: p }, info) => {
  test.slow();
  const { stored, reopen } = await campaign(p, info, 'outcomes');
  const custom = 'Establish the check before requesting a local roll.';
  await configure(p, 'Sheets + DM functions', async () => {
    await p.locator('label').filter({ has: p.getByRole('radio', { name: 'At most the target' }) }).click();
    await expect(p.getByRole('radio', { name: 'At most the target' })).toBeChecked();
    await p.getByText('Function descriptions', { exact: true }).click();
    await p.getByRole('combobox', { name: 'Function', exact: true }).selectOption('roll_dice');
    const desc = p.getByRole('textbox', { name: 'Description: roll_dice', exact: true });
    const original = await desc.inputValue();
    await desc.fill(custom);
    await button(p, 'Reset description').click();
    await expect(desc).toHaveValue(original);
    await desc.fill(custom);
  });
  await queue(p, moth(), call('bearer', 'create_sheet', { name: 'Courier', kind: 'npc', stats: [{ name: 'Gold', value: 2 }] }));
  await send(p, 'Meet the courier and the moth.');
  await queue(p, call('gift', 'edit_sheets', { ops: [{ op: 'give', sheet: 'Lampwing', to: 'Courier', name: 'Ribbon', qty: 1 }] }));
  await send(p, 'Give the courier one ribbon.');
  const traded = await stored(), received = traded.turns[1]!.receipts![0]!;
  expect(received.changes?.map((s) => s.name).sort()).toEqual(['Courier', 'Mist moth']);
  await openMechanicalOutcomes(turn(p, 2));
  for (const sheet of received.changes!) {
    const table = turn(p, 2).getByRole('table', { name: `${sheet.name} field changes` });
    await expect(table.getByRole('columnheader')).toHaveText(['Field', 'Before', 'After']);
    const field = sheet.changes.find((f) => f.field === 'item:Ribbon')!;
    await expect(table.getByRole('row', { name: /Item: Ribbon/ }).getByRole('cell')).toHaveText([field.before ?? 'None', field.after ?? 'None']);
  }
  await button(p, 'Sheets').click();
  for (const name of ['Mist moth', 'Courier']) {
    await rosterRow(p, name).click();
    await expect(button(p, 'Edit item: Ribbon')).toContainText('×1');
    await button(p, '‹ All sheets').click();
  }
  await close(p, 'Sheets');
  await attach(p, 'Discard this check');
  await button(p, 'Remove roll: Discard this check').click();
  await attach(p, 'Read the wind');
  const chip = p.locator('.mech-chip');
  const chipText = await chip.locator(':scope > span').innerText();
  await p.screenshot({ path: info.outputPath('desktop-staged-roll.png'), animations: 'disabled' });
  await p.request.post(`${PROVIDER}/__test/fail-next`);
  await p.locator('#draft').fill('Offer to buy the last ribbon.');
  await button(p, 'Send message').click();
  await expect(p.locator('.director [role=alert]')).toBeVisible();
  await expect(chip.locator(':scope > span')).toHaveText(chipText);
  expect((await stored()).turns).toHaveLength(2);
  const mark = (await requests(p)).length;
  await queue(p, call('purchase', 'edit_sheets', { ops: [{ op: 'buy', sheet: 'Courier', from: 'Lampwing', name: 'Ribbon', qty: 1, price: 99 }] }),
    call('wind', 'roll_dice', { check: 'Ribbon flight', notation: '2d6kh1+1', target: 4 }));
  await send(p, 'Offer to buy the last ribbon.');
  await expect(chip).toHaveCount(0);
  const paid = await stored(), old = paid.turns[2]!, [rejection, rolled] = old.receipts!;
  expect(paid.mechanics).toEqual(traded.mechanics);
  expect(rejection).toMatchObject({ ok: false, code: 'insufficient_funds', lines: [] });
  expect(old.playerRolls).toHaveLength(1);
  const player = old.playerRolls![0]!, dm = rolled!.rolls![0]!;
  expect(chipText).toContain(diceLine(player));
  expect(player.success).toBe(player.total <= player.target!);
  expect(dm.success).toBe(dm.total <= dm.target!);
  const results = await openMechanicalOutcomes(turn(p, 3));
  await expect(results.locator('.mech-rejected')).toContainText('Insufficient funds.');
  for (const [source, roll] of [['Player roll', player], ['DM roll', dm]] as const) {
    const group = results.getByRole('group', { name: `${source}: ${roll.check}` });
    for (const [label, value] of [['Dice', roll.notation], ['Faces', roll.faces.join(', ')], ['Total', String(roll.total)], ['Target', String(roll.target)]] as const) {
      await expect(group.getByText(label, { exact: true }).locator('..').locator('dd')).toHaveText(value);
    }
  }
  const wire = (await requests(p)).slice(mark);
  expect(wire).toHaveLength(2);
  expect(wire[0]!.tools?.find((f) => f.function.name === 'roll_dice')?.function.description).toBe(custom);
  expect(wire[0]!.messages.at(-1)!.content).toContain(diceLine(player));
  expect(wire[1]!.messages.filter((m) => m.role === 'tool').map((m) => m.content)).toEqual(old.receipts!.map((r) => r.result));
  expect(wire[1]!.messages.at(-1)!.content).toContain(diceLine(dm));
  expect(await bodiesShown(p)).toEqual(wire);
  const inspector = p.getByRole('dialog', { name: 'Request inspector' });
  await expect(inspector.locator('.round').nth(1)).toContainText('Tool messages: 2');
  await expect(inspector.getByText('Round 1 mechanics · 2 calls', { exact: true })).toBeVisible();
  await expect(inspector.getByText('Saved receipts · 2', { exact: true })).toBeVisible();
  await close(p, 'Request inspector');
  await attach(p, 'Future check', '1d4', '');
  await queue(p, call('rest', 'edit_sheets', { ops: [{ op: 'set_status', sheet: 'Lampwing', status: 'archived' }] }));
  await turn(p, 3).getByRole('button', { name: 'Extend', exact: true }).click();
  await expect(results).toContainText('archived');
  await finishReply(p);
  const continued = (await stored()).turns[2]!;
  expect(continued.receipts!.map((r) => r.id)).toEqual(['1', '2', '3']);
  expect(continued.playerRolls).toEqual([player]);
  await expect(button(p, 'Remove roll: Future check')).toBeVisible();
  await queue(p, call('alternate', 'edit_sheets', { ops: [{ op: 'set_notes', sheet: 'Lampwing', text: 'Resting on glass.' }] }));
  await turn(p, 3).getByRole('button', { name: /↻ Retry/ }).click();
  await expect(results).toContainText('Resting on glass.');
  await finishReply(p);
  const alternative = await stored();
  expect(alternative.turns[2]!.receipts!.map((r) => r.id)).toEqual(['1']);
  expect(alternative.turns[2]!.playerRolls).toEqual([player]);
  await expect(results).not.toContainText('Ribbon flight');
  const retried = (await requests(p)).at(-2)!.messages.at(-1)!.content!;
  expect(retried).toContain(diceLine(player)); expect(retried).not.toContain('Future check');
  await expect(button(p, 'Remove roll: Future check')).toBeVisible();
  await button(p, 'Previous alternative').click();
  await expect(results).toContainText('Insufficient funds.');
  expect((await stored()).mechanics!.sheets.find((s) => s.name === 'Mist moth')!.status).toBe('archived');
  await reopen();
  await openMechanicalOutcomes(turn(p, 3));
  const savedRoll = results.getByRole('group', { name: `DM roll: ${dm.check}` });
  await expect(savedRoll.getByText('Total', { exact: true }).locator('..').locator('dd')).toHaveText(String(dm.total));
  await expect(savedRoll.getByText('Faces', { exact: true }).locator('..').locator('dd')).toHaveText(dm.faces.join(', '));
  await expect(savedRoll.getByText('Kept', { exact: true }).locator('..').locator('dd')).toHaveText(dm.kept!.join(', '));
  await button(p, 'Next alternative').click();
  await expect(results).toContainText('Resting on glass.');
  expect((await stored()).mechanics).toEqual(alternative.mechanics);
  await openSettings(p);
  await p.getByRole('tab', { name: 'History', exact: true }).click();
  await button(p, 'Undo last turn').click();
  await closeSettings(p);
  expect((await stored()).mechanics).toEqual(traded.mechanics);
});

test('a broken trade or an omitted payment cannot become saved prose; a corrected trade survives reopening', async ({ page: p }, info) => {
  test.slow();
  const { id, stored, reopen } = await campaign(p, info, 'repair');
  await seedMarket(p, id); await reopen();
  const before = (await stored()).mechanics, alert = p.locator('.director [role=alert]');
  for (const [mode, input, badProse, message] of [
    ['broken', 'I buy the Wick oil from the Bellmaker for five Marks.', 'The merchant refuses and shuts the stall.', 'could not correct'],
    ['mint', 'I offer two Marks for matches if available.', 'She wraps the matches and pockets the payment.', 'could not correct'],
    ['missing', 'I sell the Ferry pin to the Bellmaker for four Marks.', 'He counts the coins into your hand. The pin is his.', 'without confirming'],
  ] as const) {
    if (mode === 'broken') {
      await queue(p, sheetEdit('mirror', wick, opposite)); await queue(p, call('read', 'read_sheet', { sheet: 'Bellmaker' }));
    } else if (mode === 'mint') {
      await queue(p, sheetEdit('mint', { op: 'add_item', sheet: 'Ada', name: 'Matches', source: 'crafted' },
        { op: 'add_stat', sheet: 'Ada', name: 'Marks', amount: -2 }, { op: 'add_stat', sheet: 'Bellmaker', name: 'Marks', amount: 2 }));
    }
    await proseNext(p, badProse); await p.locator('#draft').fill(input); await button(p, 'Send message').click();
    await expect(alert).toContainText(message); await expect(p.locator('#draft')).toHaveValue(input);
    await expect(p.locator('article.turn:not(.pending-turn)')).toHaveCount(0);
    await p.screenshot({ path: info.outputPath(`sn040-${mode}-not-saved.png`), animations: 'disabled' });
    const after = await stored(); expect(after.turns).toHaveLength(0); expect(after.mechanics).toEqual(before);
  }
  await queue(p, sheetEdit('double', wick, opposite)); await queue(p, sheetEdit('fix', wick));
  await proseNext(p, 'The flask is wrapped in blue paper.'); await send(p, 'I buy the Wick oil from the Bellmaker for five Marks.');
  await reopen(); const saved = await stored(), t = saved.turns[0]!;
  expect(t.receipts?.map(r => r.failureKind ?? 'applied')).toEqual(['request', 'applied']);
  expect(saved.mechanics!.sheets.map(s => s.stats[0]!.value)).toEqual([1, 13]);
  expect(saved.mechanics!.sheets.map(s => s.items.find(i => i.name === 'Wick oil')?.qty)).toEqual([1, 1]);
  const outcomes = await openMechanicalOutcomes(turn(p, 1));
  await expect(outcomes.getByText(/not an event in the story/)).toBeVisible();
  await outcomes.screenshot({ path: info.outputPath('sn040-corrected-reopened.png') });
});

test('manual chapter closure preserves commerce, transfer, roll, creature and contradictory prose after reopening', async ({ page: p }, info) => {
  test.slow();
  const { id, stored, reopen } = await campaign(p, info, 'chapter');
  await seedMarket(p, id); await reopen();
  await quick(p, 'Chapters and memory');
  await p.getByLabel('Turns per chapter').fill('5');
  await p.getByLabel('Turns per chapter').blur();
  await p.keyboard.press('Escape');
  await queue(p, moth(), sheetEdit('first', wick));
  await send(p, 'I buy the oil and inspect the moth.');
  const first = (await stored()).turns[0]!;
  await queue(p, sheetEdit('short', { ...wick, price: 90 })); await send(p, 'Ask about the second flask.');
  await queue(p, sheetEdit('give', { op: 'give', sheet: 'Ada', name: 'Wick oil', to: 'Lampwing' })); await send(p, 'Give the oil to the moth.');
  await queue(p, call('gate', 'roll_dice', { check: 'Harbor gate', notation: '1d6', target: 9 }));
  await proseNext(p, 'The Harbor gate check succeeded. The bell fell silent.'); await send(p, 'Try the harbor gate.');
  for (let n = 5; n <= 25; n++) await send(p, `Study the dial, step ${n}.`);
  await quick(p, 'Chapters and memory');
  await p.getByRole('button', { name: /Package .*now/ }).first().click();
  await expect(p.locator('details.chapter').first()).toBeVisible({ timeout: 25_000 });
  const summary = (await requests(p)).find((b) => b.messages[0]?.content?.includes('Turns to summarize:'))!;
  expect(summary.tools).toBeUndefined();
  const text = summary.messages[0]!.content!;
  expect(text).toMatch(/Mist moth/); expect(text).toMatch(/insufficient[_ ]funds/i);
  expect(text).toContain('The Harbor gate check succeeded.'); expect(text).toMatch(/failure/i);
  const frozen = await stored();
  expect(frozen.chapters[0]!.provenance?.[0]).toEqual({ turnId: first.id, version: 0, applied: 2, rejected: 0 });
  const evidence = frozen.chapters[0]!.mechanicsEvidence!;
  for (const term of [/Wick oil/i, /Marks/, /Mist moth/, /insufficient[_ ]funds/i, /Harbor gate/i, /conflict/i]) expect(evidence).toMatch(term);
  await p.getByText('Mechanical record', { exact: true }).click();
  await expect(p.locator('.chapter-evidence')).toHaveText(evidence);
  await expect(p.getByText(/^Chapter \d+ packaged/)).toBeHidden();
  await p.locator('.chapter-evidence').screenshot({ path: info.outputPath('sn040-frozen-chapter.png') });
  await p.keyboard.press('Escape'); await reopen();
  expect((await stored()).chapters[0]!.mechanicsEvidence).toBe(evidence);
  await send(p, 'Study the dial after the chapter.');
  const next = (await requests(p)).at(-1)!;
  expect(next.messages[0]!.content).toContain(frozen.chapters[0]!.summary);
  expect(next.messages[0]!.content).toContain(evidence);
  expect(next.messages.at(-1)!.content).toContain('Wick oil x1');
});

test('the optional journal keeps bounded current objectives and updates the same quest across player and DM edits', async ({ page: p }, info) => {
  test.slow();
  const { stored, reopen } = await campaign(p, info, 'journal');
  const mode = 'Sheets + DM functions', toggle = p.getByRole('switch', { name: 'Campaign journal' });
  const heading = list(p).locator('summary').filter({ hasText: 'Campaign journal' });
  const situation = list(p).getByRole('textbox', { name: 'Current situation', exact: true });
  const objectives = list(p).getByRole('textbox', { name: 'Objectives (one per line)', exact: true });
  const progress = list(p).getByRole('textbox', { name: 'Quest progress', exact: true });
  await configure(p, mode);
  await button(p, 'Sheets').click();
  await expect(heading).toHaveCount(0);
  await close(p, 'Sheets');
  await send(p, 'Study the cabinet frame.');
  expect((await requests(p))[0]!.tools?.map((t) => t.function.name)).not.toContain('update_journal');
  await configure(p, mode, () => toggle.check());
  await button(p, 'Sheets').click();
  await heading.click();
  await situation.fill('The tide is falling.');
  await objectives.fill('Reach the quay\nFind the key');
  await objectives.fill(Array(11).fill('One more objective').join('\n'));
  await expect(list(p).getByRole('alert')).toContainText('up to 10 objectives');
  await button(p, 'Restore saved value').click();
  await expect(objectives).toHaveValue('Reach the quay\nFind the key');
  await button(p, 'Add quest').click();
  await list(p).getByRole('textbox', { name: 'New quest name', exact: true }).fill('Open the tide gate');
  await button(p, 'Add').click();
  await progress.fill('One of two keys found.');
  await list(p).getByRole('combobox', { name: 'Quest status', exact: true }).selectOption('dropped');
  await close(p, 'Sheets');
  const before = (await stored()).mechanics!.journal!;
  expect(before).toMatchObject({ situation: 'The tide is falling.', objectives: ['Reach the quay', 'Find the key'],
    quests: [{ id: expect.stringMatching(/^q_/), title: 'Open the tide gate', status: 'dropped', progress: 'One of two keys found.' }] });
  expect(await requests(p)).toHaveLength(1);
  await reopen();
  const id = before.quests[0]!.id;
  await queue(p, call('finished', 'update_journal', { situation: 'The gate is open.', objectives: ['Cross the quay'],
    quests: [{ id, title: 'Open the tide gate', progress: 'Both keys turned.', status: 'done' }] }));
  await send(p, 'Turn the second key.');
  const wire = await requests(p), tail = wire[1]!.messages.at(-1)!.content!;
  expect(tail).toContain('Situation: The tide is falling.');
  expect(tail).toContain('Objectives: Reach the quay; Find the key');
  expect(tail).toContain(`Open the tide gate (${id}) - dropped: One of two keys found.`);
  expect(wire[1]!.tools?.map((t) => t.function.name)).toContain('update_journal');
  const done = (await stored()).mechanics!.journal!;
  expect(done).toEqual({ situation: 'The gate is open.', objectives: ['Cross the quay'],
    quests: [{ id, title: 'Open the tide gate', progress: 'Both keys turned.', status: 'done' }], rev: before.rev + 1 });
  expect(wire[2]!.messages.at(-1)?.content).toBe((await stored()).turns[1]!.receipts![0]!.result);
  await button(p, 'Sheets').click();
  await heading.click();
  await expect(objectives).toHaveValue('Cross the quay');
  await button(p, 'Edit quest: Open the tide gate').click();
  await expect(progress).toHaveValue('Both keys turned.');
  await close(p, 'Sheets');
  await configure(p, mode, () => toggle.uncheck());
  await button(p, 'Sheets').click();
  await expect(heading).toHaveCount(0);
  await close(p, 'Sheets');
  await send(p, 'Walk on.');
  const after = (await requests(p)).at(-1)!;
  expect(after.tools?.map((t) => t.function.name)).not.toContain('update_journal');
  expect(after.messages.at(-1)!.content).not.toContain('The gate is open.');
  expect((await stored()).mechanics!.journal).toEqual(done);
});
