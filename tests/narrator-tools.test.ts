import { describe, expect, it } from 'vitest';
import { createSampleStory } from './fixtures.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { newCharacter } from '../src/core/factory.ts';
import { NANOGPT_BASE_URL, OPENCODE_BASE_URL, OPENROUTER_BASE_URL } from '../src/core/endpoint.ts';
import { toolContinuation } from '../src/core/narratorTools.ts';
import { EXPANSION_PACKS } from '../src/core/packs.ts';
import { buildRequest, prefixHash } from '../src/core/prompts.ts';
import { runTurn, undoLast, type Transport } from '../src/core/runTurn.ts';
import { deleteFrom, forkStoryAtTurn, retryLast, selectSwipe } from '../src/core/actions.ts';
import { hydrateStory, parseSave, serializeSave } from '../src/core/storage.ts';
import { parseStoryImport } from '../src/core/storyImport.ts';
import { buildSheetUpdateRequest, planPendingSheets, shouldAutoRunSheetAi } from '../src/core/sheetAi.ts';
import { reconcileSheets } from '../src/core/sheetReconcile.ts';
import { recordSpend } from '../src/core/spend.ts';
import { buildTelemetryEntry } from '../src/core/telemetryLog.ts';
import { sceneCastAt } from '../src/core/sceneCast.ts';
import type { ChatBody, GenerateOk, Story, ToolCall } from '../src/core/types.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'test', baseUrl: OPENROUTER_BASE_URL, provider: undefined, reasoning: undefined };
const call = (id: string, name: string, args: object): ToolCall =>
  ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const reply = (content: string, ...calls: ToolCall[]): GenerateOk => ({
  ok: true, content, request: { url: 'mock:', body: '' }, requestId: null, model: 'test', providerExtras: {},
  finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls, usage: { cost: 0.001, currency: 'USD' },
});
const preview = (s: Story, input: string) => {
  const b = buildRequest(s, settings, input);
  if (!b.ok) throw new Error(b.reason);
  return b.body;
};
const ledger = () => {
  const s = createSampleStory();
  s.packs = { narratorTools: true, codex: true };
  s.codex = [
    { id: 'x_note', title: 'The writ', category: 'item', slug: 'writ', description: 'private author note',
      writable: false, origin: 'author', content: 'Only {{user}} may sail.', pinned: false, revealed: false, unlockable: true,
      readOnce: true, callWhen: 'Someone claims the ferry', negativeKeywords: ['dream'], lockedHint: 'player teaser' },
    { id: 'x_log', title: 'Toll', category: 'record', slug: 'toll', description: '',
      writable: true, origin: 'author', content: 'Unpaid', pinned: true, revealed: true },
  ];
  return s;
};

function party() {
  const parsed = parseStoryImport(JSON.stringify({ format: 'sillynexus.story', version: 3, story: {
    title: 'Quay', premise: 'The crossing.', opening: 'A boat waits.',
    packs: { sheets: true, notes: true, dynamicCast: true, theatre: false },
    play: { sheets: { enabled: true, updates: 'direct', model: 'auxiliary' } },
    cast: [
      { name: 'Alex', isPlayer: true, sheet: 'Vitals:\nHP: 18/20\nMoney:\nGold: 13' },
      { name: 'Iria', cover: 'i.png', context: { aliases: ['Medic', 'Twin'] },
        sheet: 'Vitals:\nMP: 120/120\n!HP: 8/8\nFocus: 17/20\nInventory:\nFlask x2\n!Money:\nGold: 50',
        sheetOptions: { context: { rules: [{ section: 'Vitals', field: 'Focus', mode: 'never' }] } } },
      { name: 'Kuro', cover: 'k.png', sheet: 'Vitals:\nHP: 11/12\nMoney:\nGold: 7', sheetOptions: { aliases: ['Crow', 'Twin'] } },
      { name: 'Arlan', cover: 'a.png', sheet: 'Vitals:\nHP: 77/88', personality: 'ARLAN_VOICE' },
    ],
  } }), new Map(['i.png', 'k.png', 'a.png'].map((name, i) => [name, String(i + 1).repeat(32)])));
  if (!parsed.ok) throw new Error(parsed.errors.join('; '));
  const s = parsed.stories[0]!;
  s.turns[0]!.sceneCast = { castIds: s.cast.slice(1, 3).map(c => c.id), sheetIds: [] };
  return s;
}

const SHEET_TOOLS = ['update_sheets', 'create_character_sheet', 'read_character_sheet'];
const answers = (body: ChatBody) => body.messages.filter(m => m.role === 'tool').map(m => m.content);
const mp = { character: 'Medic', section: 'Vitals', line: 'MP: 118/120' };
const gold = { character: 'Crow', section: 'Money', line: 'Gold: 5' };

describe('native sheet editing', () => {
  it('supplies the sheet and scene contract with custom writing, even without the optional guide', async () => {
    const s = party();
    s.narratorGuide = false;
    s.play!.language = 'Spanish';
    s.prompts.system = 'CUSTOM_SYSTEM';
    s.prompts.narrator = 'CUSTOM_VOICE';
    s.prompts.notes = 'CUSTOM_NOTES';
    s.prompts.notesTurn = 'Private plan: {{notes}}';
    const saved = structuredClone(s.prompts);
    const first = preview(s, 'Wait.');
    expect(first.messages[0]?.content).toContain('Scene cast: ["Name", "Other name"]');
    expect(first.messages[0]?.content).toContain('Scene cast: []');
    expect(first.messages[0]?.content).toContain('update_sheets');
    expect(first.messages[0]?.content).toContain('create_character_sheet');
    expect(first.messages[0]?.content).toContain('CUSTOM_VOICE');
    expect(first.messages.at(-1)?.content).toContain('NPCs at start: ["Iria","Kuro"]');
    expect(first.messages.at(-1)?.content).toContain('End <notes> with the complete Scene cast line');
    expect(preview(s, '[OOC: Who is here?]').messages.at(-1)?.content).not.toContain('NPCs at start:');
    const turn = await runTurn(s, settings, 'Wait.', async () => reply('Rain.\n<notes>Wait for the tide.\nScene cast: ["Crow"]</notes>'));
    if (!turn.ok) throw new Error('Narration failed');
    const next = preview(hydrateStory(structuredClone(turn.story))!, 'Hold.');
    expect(next.messages[0]).toEqual(first.messages[0]);
    expect(next.messages.at(-1)?.content).toContain('NPCs at start: ["Kuro"]');
    expect(next.messages.at(-1)?.content).toContain('Private plan: Wait for the tide.');
    expect(next.messages.at(-1)?.content).not.toContain('Scene cast: ["Crow"]');
    expect(turn.story.prompts).toEqual(saved);
    expect(turn.story.play?.language).toBe('Spanish');
    s.play!.notes = false;
    expect(JSON.stringify(preview(s, 'Hold.'))).not.toMatch(/Scene cast:|NPCs at start/);
    expect(preview(s, 'Hold.').tools?.map(t => t.function.name)).toEqual(SHEET_TOOLS);
  });

  it('creates linked and standalone characters alongside edits, with no automatic presence', async () => {
    const s = party();
    const pilot = newCharacter({ name: 'Nia Vale', context: { aliases: ['Pilot'] } });
    s.cast.push(pilot);
    const batch = [
      call('edit', 'update_sheets', { changes: [mp] }),
      call('pilot', 'create_character_sheet', { character: 'Pilot', rows: [{ section: 'Vitals', line: 'HP: 7/9' }, { section: 'Inventory', line: 'Rope x2' }] }),
      call('mara', 'create_character_sheet', { character: 'Mara', rows: [{ section: 'Spells', line: 'Mist (I): 2 MP' }] }),
    ];
    const queue = [reply('', ...batch), reply('Mara walks in.\n<notes>Scene cast: ["Mara"]</notes>')];
    const run = await runTurn(s, settings, 'Wait.', async () => queue.shift()!);
    if (!run.ok) throw new Error('Failed to create sheets');
    expect(run.requests.map(r => r.purpose)).toEqual(['narration', 'narration']);
    expect(run.turn.receipts?.[0]?.ok).toBe(true);
    const feedback = answers(run.requests[1]!.body).join('\n');
    expect(feedback).toContain('MP: 118/120');
    expect(feedback).toContain('## Nia Vale (new sheet)\nVitals → HP: 7/9\nInventory → Rope x2');
    expect(feedback).toContain('## Mara (new sheet)\nSpells → Mist (I): 2 MP');
    expect(run.turn.receipts?.[1]?.changes).toMatchObject([{ name: 'Nia Vale', created: true, changes: [{ field: 'HP', before: null, after: '7/9' }, { field: 'Rope', after: 'x2' }] }]);
    expect(feedback).not.toContain('Flask');
    const list = run.story.sheets!.list;
    expect(list).toHaveLength(6);
    expect(list[4]).toMatchObject({ name: 'Nia Vale', castId: pilot.id, origin: 'ai', text: 'Vitals:\nHP: 7/9\nInventory:\nRope x2' });
    expect(list[5]).toMatchObject({ name: 'Mara', castId: null, origin: 'ai', text: 'Spells:\nMist (I): 2 MP' });
    const copy = parseSave(serializeSave([run.story]));
    if (!copy.ok) throw new Error(copy.reason);
    const restored = copy.stories[0]!;
    expect(sceneCastAt(restored)?.sheetIds).toEqual([restored.sheets!.list[5]!.id]);
    const tail = preview(restored, 'A note from Pilot.').messages.at(-1)!.content;
    expect(tail).toContain('Mist (I): 2 MP');
    expect(tail).not.toContain('HP: 7/9');
    expect(undoLast(restored)?.sheets?.list).toHaveLength(4);
    const retry = await retryLast(restored, settings, async () => reply('No one comes.'));
    if (!retry.ok) throw new Error('Retry failed');
    expect(retry.story.sheets?.list).toHaveLength(4);
    const back = selectSwipe(retry.story, 1, 0)!;
    expect(back.sheets?.list).toHaveLength(6);
    const mara = back.sheets!.list[5]!;
    Object.assign(mara, { send: 'never', aiUpdates: false, aliases: ['Ferrier'], text: 'Spells:\n!Mist (I): 2 MP' });
    const other = selectSwipe(back, 1, 1)!;
    const reload = parseSave(serializeSave([other]));
    if (!reload.ok) throw new Error(reload.reason);
    const returned = selectSwipe(reload.stories[0]!, 1, 0)!;
    expect(returned.sheets!.list[5]).toMatchObject({ send: 'never', aiUpdates: false, aliases: ['Ferrier'], text: 'Spells:\n!Mist (I): 2 MP' });
    expect(sceneCastAt(returned)?.sheetIds).toEqual([returned.sheets!.list[5]!.id]);
    expect(preview(returned, 'Wait.').messages.at(-1)!.content).not.toContain('Mist (I)');
    const cancelled = [reply('', ...batch), { aborted: true as const }];
    const stopped = await runTurn(s, settings, 'Wait.', async () => cancelled.shift()!);
    expect(stopped).toMatchObject({ ok: false, aborted: true });
    expect(s.sheets?.list).toHaveLength(4);
  });

  it('blocks opted-out, duplicate, ambiguous, empty or disabled creation, including aliases', async () => {
    const s = party();
    const excluded = newCharacter({ name: 'Nia Vale', context: { aliases: ['Pilot'] } });
    s.cast.push(excluded, newCharacter({ name: 'Sleep', context: { mode: 'dormant' } }));
    s.sheets!.excluded.push(excluded.id, 'Removed');
    for (const name of ['Pilot', 'Sleep', 'Removed', 'Twin', 'Medic', 'Alex', 'Newcomer', 'Disabled']) {
      s.sheets!.settings.others = name !== 'Disabled';
      const queue = [reply('', call('party', 'create_character_sheet', {
        character: name, rows: name === 'Newcomer' ? [] : [{ section: 'Vitals', line: 'HP: 7/9' }],
      })), reply('The tide turns.')];
      const run = await runTurn(s, settings, 'Wait.', async () => queue.shift()!);
      if (!run.ok) throw new Error('Narration failed');
      expect(run.turn.receipts?.[0]?.ok, name).toBe(false);
      expect(run.story.sheets!.list.map(sh => sh.text)).toEqual(s.sheets!.list.map(sh => sh.text));
      if (name === 'Disabled') expect(run.requests[0]!.body.tools!.map(t => t.function.name)).not.toContain('create_character_sheet');
      if (name === 'Medic') expect(answers(run.requests[1]!.body)[0]).toContain('MP: 120/120');
    }
  });

  it('creates only named recurring targets in auxiliary mode and never sends the unrelated roster', async () => {
    const s = party();
    s.sheets!.settings.updates = 'narrator';
    const queue = [
      reply('', call('sync', 'sheet_ai', { characters: ['Mara'], create: ['Mara'], changes: 'Iria sees Mara, the returning pilot with 8 HP.' })),
      reply('## Mara (new)\nVitals:\nHP: 8\n## Bystander (new)\nVitals:\nHP: 4'), reply('The pilot returns.\n<notes>Scene cast: ["Mara"]</notes>'),
    ];
    const run = await runTurn(s, settings, 'Wait.', async () => queue.shift()!);
    if (!run.ok) throw new Error('Auxiliary creation failed');
    expect(run.requests.map(r => r.purpose)).toEqual(['narration', 'sheets', 'narration']);
    const aux = run.requests[1]!.body.messages.at(-1)!.content;
    expect(aux).toContain('Mara');
    expect(aux).not.toMatch(/MP: 120|Flask|Gold: 13|HP: 77/);
    expect(run.story.sheets!.list).toHaveLength(5);
    expect(run.story.sheets!.list.at(-1)).toMatchObject({ name: 'Mara', text: 'Vitals:\nHP: 8' });
    expect(run.requests[2]!.body.messages.at(-1)!.content).toContain('Vitals → HP: 8');
    expect(run.requests[2]!.body.messages.at(-1)!.content).not.toContain('Bystander');
  });

  it('adds a new named condition and removes a counted row without exposing its old value', async () => {
    const s = party();
    const batch = call('edit', 'update_sheets', { changes: [
      { character: 'Iria', section: 'Conditions', line: 'Dazed' },
      { character: 'Iria', section: 'Inventory', line: 'Flask', remove: true },
    ] });
    const queue = [reply('', batch), reply('The flask shatters.')];
    const run = await runTurn(s, settings, 'Wait.', async () => queue.shift()!);
    if (!run.ok) throw new Error('Edit failed');
    const result = run.requests[1]!.body.messages.at(-1)!.content;
    expect(result).toContain('Conditions → Dazed');
    expect(result).toContain('Inventory → Flask: removed');
    expect(result).not.toMatch(/Flask x2|MP:/);
    expect(run.story.sheets!.list[1]!.text).toContain('Conditions:\nDazed');
    expect(run.story.sheets!.list[1]!.text).not.toContain('Flask');
  });

  it('uses one narrator request without edits, two with a batch, never a Sheet AI request', async () => {
    const s = party();
    const before = structuredClone(s);
    const idle = await runTurn(s, settings, 'Wait.', async () => reply('Rain falls.'));
    if (!idle.ok) throw new Error('Narration failed');
    expect(idle.requests.map(req => req.purpose)).toEqual(['narration']);
    expect(shouldAutoRunSheetAi(idle.story)).toBe(false);
    expect(planPendingSheets(idle.story).waitingTurns).toBe(0);
    expect(buildSheetUpdateRequest(s, 0, 1, settings.baseUrl, true, settings.model).ok).toBe(false);
    const check = await reconcileSheets(s, settings.baseUrl, {
      includeUsage: true, signal: new AbortController().signal, onProgress: () => {},
      generate: async () => { throw new Error('Unexpected request'); }, onRequest: () => { throw new Error('Unexpected call'); },
    });
    expect(check).toMatchObject({ ok: false, error: expect.stringContaining('Direct') });
    const queue = [
      { ...reply('', call('s', 'update_sheets', { changes: [mp, gold] })), reasoning: 'Keep the original plan.', reasoningField: 'reasoning_content' as const },
      reply('They cast and pay.\n<notes>Scene cast: ["Kuro"]</notes>'),
    ];
    const run = await runTurn(s, settings, 'I read a letter from Arlan.', async () => queue.shift()!);
    if (!run.ok) throw new Error('Direct update failed');
    const [first, last] = run.requests;
    expect(run.requests.map(r => [r.purpose, r.body.model])).toEqual([['narration', 'test'], ['narration', 'test']]);
    expect(first!.body.tools?.map(t => t.function.name)).toEqual(SHEET_TOOLS);
    expect(first!.body.messages[0]!.content).not.toContain('A separate updater reads');
    const user = first!.body.messages.at(-1)!.content;
    expect(user).toContain('ARLAN_VOICE');
    expect(user).toContain('Flask x2');
    expect(user).toContain('HP: 11/12');
    expect(user).toContain('Gold: 13');
    expect(user).not.toMatch(/HP: 77|Focus: 17/);
    expect(last!.body.messages.slice(0, -2)).toEqual(first!.body.messages);
    expect(last!.body.tools).toEqual(first!.body.tools);
    expect(last!.body.messages.at(-2)).toMatchObject({ role: 'assistant', reasoning_content: 'Keep the original plan.' });
    const result = last!.body.messages.at(-1)!;
    expect(result).toMatchObject({ role: 'tool', tool_call_id: 's' });
    expect(result.content).toContain('MP: 118/120');
    expect(result.content).toContain('Gold: 5');
    expect(result.content).not.toMatch(/MP: 120|HP:|Flask|Gold: (7|13|50)|Focus|ARLAN/);
    expect(run.turn.sheetUpdate?.changes.map(c => c.sheetId)).toEqual(s.sheets!.list.slice(1, 3).map(sh => sh.id));
    expect(run.turn.sentSheetIds).toEqual(s.sheets!.list.slice(0, 3).map(sh => sh.id));
    expect(run.story.sheets?.history).toHaveLength(2);
    expect(preview(run.story, 'Iria?').messages.at(-1)?.content).not.toMatch(/MP: 118|Flask/);
    expect(run.story.sheets?.list[1]?.records?.stats[0]).toMatchObject({ name: 'MP', value: '118', max: '120' });
    expect(s).toEqual(before);
    const alt = await retryLast(run.story, settings, async () => reply('Nobody moves.'));
    if (!alt.ok) throw new Error('Retry failed');
    expect(alt.story.sheets!.history).toEqual([]);
    expect(alt.story.sheets!.list[1]!.text).toContain('MP: 120/120');
    const copy = parseSave(serializeSave([alt.story]));
    if (!copy.ok) throw new Error(copy.reason);
    const restored = selectSwipe(copy.stories[0]!, 1, 0)!;
    expect(restored.sheets!.settings.updates).toBe('direct');
    expect(restored.sheets!.history.map(c => c.sheetId)).toEqual(restored.sheets!.list.slice(1, 3).map(sh => sh.id));
    expect(restored.sheets!.list[1]!.text).toContain('MP: 118/120');
    expect(undoLast(restored)?.sheets?.list[1]?.text).toContain('MP: 120/120');
    expect(undoLast(restored)?.sheets?.history).toEqual([]);
  });

  it('saves the valid rows, explains each refused one without leaking private values and accepts the correction', async () => {
    const s = party();
    for (const [invalid, reason] of [
      [{ ...mp, character: 'Twin' }, /more than one character/], [{ ...mp, character: 'Stranger' }, /no sheet under this name.*Iria, Kuro/],
      [{ ...mp, line: 'Focus: 0/20' }, /private/], [{ ...mp, section: 'Attributes', line: 'Focus: 0/20' }, /private/],
      [{ ...mp, line: 'HP: 1/8' }, /locked/], [{ ...mp, section: 'Money', line: 'Gold: 0' }, /locked/],
      [{ ...mp, line: 'MP: -2' }, /reads like a difference.*MP: 118\/120/], [{ ...mp, line: 'MP: 1\nHP: 7' }, /one row per change/],
      [{ ...mp, line: 'MP: fine' }, /holds a number/], [{ ...mp, section: 'Notes', line: 'Something new' }, /no section called/],
      [{ ...mp, section: 'Inventory', line: 'Flask x1', remove: true }, /There are 2.*Flask x1/],
      [{ ...mp, section: 'Skills', line: 'Fencing', remove: true }, /nothing to remove/],
    ] as const) {
      const queue = [
        reply('', call('edit', 'update_sheets', { changes: [gold, invalid] })),
        reply('', call('fix', 'update_sheets', { changes: [mp] })), reply('Still waiting.'),
      ];
      const run = await runTurn(s, settings, 'Nothing.', async () => queue.shift()!);
      if (!run.ok) throw new Error('No feedback');
      const [first, second] = answers(run.requests.at(-1)!.body);
      expect(first, JSON.stringify(invalid)).toMatch(reason);
      expect(first).toContain('Money → Gold: 5');
      expect(first).not.toMatch(/17\/20|HP: 77|Gold: 50/);
      expect(second).toContain('MP: 118/120');
      expect(run.turn.receipts?.map(r => [r.ok, r.code])).toEqual([[true, 'partial'], [true, undefined]]);
      expect(run.story.sheets!.list[1]!.text).toBe(s.sheets!.list[1]!.text.replace('120/120', '118/120'));
      expect(run.story.sheets!.history).toHaveLength(2);
      expect(run.turn.sheetUpdate?.changes).toHaveLength(2);
    }
    for (const patch of [{ aiUpdates: false }, { status: 'archived' as const }, { send: 'never' as const }]) {
      const copy = structuredClone(s);
      Object.assign(copy.sheets!.list[1]!, patch);
      const queue = [reply('', call('edit', 'update_sheets', { changes: [mp] })), reply('No effect.')];
      const run = await runTurn(copy, settings, 'Nothing.', async () => queue.shift()!);
      expect(run.ok && run.turn.receipts?.[0]?.ok).toBe(false);
    }
    s.prompts.sheetsTurn = '';
    const queue = [reply('', call('edit', 'update_sheets', { changes: [mp] })), reply('The tide turns.')];
    const omitted = await runTurn(s, settings, 'Wait.', async () => queue.shift()!);
    expect(omitted.ok && omitted.turn.receipts?.[0]?.ok).toBe(false);
    expect(omitted.ok && omitted.turn.sentSheetIds).toEqual([]);
  });

  it('reads rows the way models write them: copied, renamed, reworded or confirmed', async () => {
    const s = party();
    const hero = s.sheets!.list[0]!;
    hero.text = 'Vitals:\nHP: 18/20\nJob: Fighter Lv 1 (Base 1/15)\nKarma: 40\nAttributes:\nRace: Unknown\nSkills:\nFamily Gift (Dormant): Asleep for now\nHeavy Edge (Novice): 4 Focus, one blow\nInventory:\nArrow (fire) x3\nArrow (ice) x2\nPotion x2 (to sell)';
    const send = async (...changes: object[]) => {
      const queue = [reply('', call('a', 'update_sheets', { changes: changes.map(c => ({ character: 'Alex (the protagonist)', section: 'Vitals', ...c })) })), reply('Done.')];
      const run = await runTurn(s, settings, 'Go.', async () => queue.shift()!);
      if (!run.ok) throw new Error(run.ok === false && !run.aborted ? run.message : 'stopped');
      return { text: run.story.sheets!.list[0]!.text, receipt: run.turn.receipts![0]! };
    };
    expect((await send({ line: 'HP: 18/20 => 12/20' })).text).toContain('HP: 12/20');
    expect((await send({ line: 'HP: 12' })).text).toContain('HP: 12/20');
    expect((await send({ line: 'Job: Wizard Lv 1' })).text).toContain('Job: Wizard Lv 1\n');
    expect((await send({ section: 'attributes', line: '- Race: Human+' })).text).toContain('Race: Human+');
    expect((await send({ section: 'Vitals', line: 'Race: Human+' })).text).toContain('Attributes:\nRace: Human+');
    expect((await send({ section: 'Attributes', line: 'Alignment: Neutral' })).text).toContain('Alignment: Neutral');
    expect((await send({ section: 'Skills', line: 'Heavy Edge (Expert)' })).text).toContain('Heavy Edge (Expert): 4 Focus, one blow');
    const swapped = await send({ section: 'Skills', line: 'Family Gift (Dormant): Asleep for now', remove: true }, { section: 'Skills', line: 'Family Gift (Novice): Bright Lantern' });
    expect(swapped.text).toContain('Family Gift (Novice): Bright Lantern');
    expect(swapped.text).not.toContain('Dormant):');
    const arrows = await send({ section: 'Inventory', line: 'Arrow (ice) x1' }, { section: 'Inventory', line: 'Arrow (stone) x4' }, { section: 'Inventory', line: 'Potion x1' });
    expect(arrows.text).toContain('Arrow (fire) x3\nArrow (ice) x1\nPotion x1 (to sell)\nArrow (stone) x4');
    // The same signed row twice is a confirmation, not a loop.
    const queue = [1, 2].map(n => reply('', call(`k${n}`, 'update_sheets', { changes: [{ character: 'you', section: 'Vitals', line: 'Karma: -20' }] })));
    const run = await runTurn(s, settings, 'Go.', async () => queue.shift() ?? reply('Done.'));
    expect(run.ok && run.turn.receipts?.map(r => r.ok)).toEqual([false, true]);
    expect(run.ok && run.story.sheets!.list[0]!.text).toContain('Karma: -20');
  });

  it('finds the row the narrator means: balances, renamed items, worn pairs and gauges with units', async () => {
    const s = party();
    const sheet = s.sheets!.list[2]!;
    sheet.text = 'Vitals:\nMana: 120/120 MP\nMoney:\n50 gold\nInventory:\nSword x1 - old\nRope (frayed) x2\nShield (oak) x1\nEquipment:\nRing: Silver band\nRing: Ruby ring';
    const row = (section: string, line: string, remove = false) => ({ character: 'Kuro', section, line, ...(remove ? { remove } : {}) });
    const play = async (...changes: object[]) => {
      const queue = [reply('', call('a', 'update_sheets', { changes })), reply('Done.')];
      const r = await runTurn(s, settings, 'Go', async () => queue.shift()!);
      if (!r.ok) throw new Error(r.aborted ? 'stopped' : r.message);
      return { text: r.story.sheets!.list[2]!.text, said: r.turn.receipts![0]!.result };
    };
    const first = await play(row('Money', '45 gold'), row('Vitals', 'Mana: 90 MP'), row('Inventory', 'Sword (broken) x1'), row('Inventory', 'Shield x2'),
      row('Inventory', 'Rope (frayed)', true), row('Inventory', 'Rope x1'), row('Equipment', 'Ring: Ruby ring', true));
    expect(first.text).toBe('Vitals:\nMana: 90/120 MP\nMoney:\ngold: 45\nInventory:\nSword (broken) x1 - old\nRope x1\nShield (oak) x2\nEquipment:\nRing: Silver band');
    expect(first.said).not.toContain('Not saved');
    expect(first.said).not.toMatch(/gold: removed/i);
    expect((await play(row('Money', 'Gold: 40'))).text).toContain('Money:\nGold: 40\nInventory');
    expect((await play(row('Money', 'gold', true))).text).not.toMatch(/gold/i);
    expect((await play(row('Equipment', 'Ring: Ruby ring', true), row('Equipment', 'Ring: Gold ring'))).text).toMatch(/Ring: Silver band\nRing: Gold ring$/);
    sheet.text = 'Vitals:\nHP: 18/20\nMoney:\n50 gold\nInventory:\nTorch x3\nArrow x20';
    expect((await play(row('Vitals', 'HP: 14 (bleeding)'), row('Inventory', 'Torch x2'), row('Inventory', 'Torch (lit) x1'), row('Inventory', 'Arrow (fire) x5'))).text)
      .toBe('Vitals:\nHP: 14/20 (bleeding)\nMoney:\n50 gold\nInventory:\nTorch x2\nArrow x20\nTorch (lit) x1\nArrow (fire) x5');
    // A private balance stays private in either form.
    sheet.context = { rules: [{ section: 'Money', field: 'Gold', mode: 'never' }] };
    const sent = preview(s, 'Go').messages.at(-1)!.content;
    expect(sent).toContain('Torch x3');
    expect(sent).not.toContain('50 gold');
    delete sheet.context;
    // With scene tracking off, an unmentioned character shares only its fixed fields until the narrator asks for the rest.
    const quiet = party();
    quiet.packs!.notes = false;
    Object.assign(quiet.sheets!.list[3]!, { status: 'active', text: 'Vitals:\nHP: 77/88\nMoney:\nGold: 3', context: { rules: [{ section: 'Vitals', field: 'HP', mode: 'always' }] } });
    const asked = [reply('', call('r', 'read_character_sheet', { character: 'Arlan' })),
      reply('', call('u', 'update_sheets', { changes: [{ character: 'Arlan', section: 'Money', line: 'Gold: 2' }] })), reply('Done.')];
    const spent = await runTurn(quiet, settings, 'Go', async () => asked.shift()!);
    expect(spent.ok && spent.story.sheets!.list[3]!.text).toContain('Gold: 2');
    // One long row without a colon must not cost the receipt when the story is opened again.
    const long = `Cursed ${'by the old well '.repeat(12)}`.trim();
    const queue = [reply('', call('a', 'update_sheets', { changes: [row('Conditions', long)] })), reply('Done.')];
    const cursed = await runTurn(s, settings, 'Go', async () => queue.shift()!);
    if (!cursed.ok) throw new Error('The row was refused');
    expect(hydrateStory(structuredClone(cursed.story))!.turns.at(-1)?.receipts).toHaveLength(1);
  });

  it('shows the sheet of someone outside the scene before it can be edited, on request or when an edit targets them', async () => {
    const s = party();
    const arlan = { character: 'Arlan', section: 'Vitals', line: 'HP: 60/88' };
    for (const first of [call('r', 'read_character_sheet', { character: 'Arlan' }), call('r', 'update_sheets', { changes: [arlan] })]) {
      expect(preview(s, 'Wait.').messages.at(-1)!.content).toContain('Also have a sheet, not shown because they are not in the scene: Arlan');
      const queue = [reply('', first), reply('', call('w', 'update_sheets', { changes: [arlan] })), reply('News of Arlan.')];
      const run = await runTurn(s, settings, 'Wait.', async () => queue.shift()!);
      if (!run.ok) throw new Error('Failed');
      expect(answers(run.requests[1]!.body)[0]).toContain('HP: 77/88');
      expect(run.story.sheets!.list[3]!.text).toContain('HP: 60/88');
      expect(run.turn.sentSheetIds).toHaveLength(4);
    }
    s.sheets!.list[3]!.send = 'never';
    const queue = [reply('', call('r', 'read_character_sheet', { character: 'Arlan' })), reply('Nothing.')];
    const run = await runTurn(s, settings, 'Wait.', async () => queue.shift()!);
    expect(run.ok && answers(run.requests[1]!.body)[0]).not.toContain('77');
  });

  it('discards all staged edits on a stop or provider failure and accepts later batches', async () => {
    const s = party(), original = structuredClone(s);
    const batch = call('edit', 'update_sheets', { changes: [mp, gold] });
    for (const finish of [{ aborted: true as const }, { ok: false as const, error: { code: 'timeout', message: 'Test' } },
      { ...reply('Partial.'), finishReason: 'length' },
      { ...reply('Partial.\n<notes>Scene cast: []</notes>'), finishReason: 'content_filter' }]) {
      const queue = [reply('', batch), finish];
      const run = await runTurn(s, settings, 'Begin.', async () => queue.shift()!);
      expect(run.ok).toBe(false);
      expect(run.requests[0]?.receipts?.[0]?.ok).toBe(true);
      expect(s).toEqual(original);
    }
    const queue = [reply('', batch, call('again', 'update_sheets', { changes: [{ ...mp, line: 'MP: 116/120' }] })), reply('Finished.')];
    const run = await runTurn(s, settings, 'Begin.', async () => queue.shift()!);
    if (!run.ok) throw new Error('No final reply');
    expect(run.turn.receipts?.map(r => r.ok)).toEqual([true, true]);
    expect(run.story.sheets?.list[1]?.text).toContain('MP: 116/120');
    expect(run.story.sheets?.history).toHaveLength(3);
    expect(undoLast(run.story)?.sheets?.list[1]?.text).toContain('MP: 120/120');
    expect(run.requests).toHaveLength(2);
  });

  it('sends only the affected names to the optional auxiliary and returns only visible final values', async () => {
    const s = party();
    s.sheets!.settings.updates = 'narrator';
    s.sheets!.list[1]!.status = 'active';
    s.sheets!.manualFixes = ['Iria: sheet edited by hand', 'Kuro: sheet edited by hand'];
    for (const args of [
      { changes: 'Medic spent two MP.' },
      { characters: ['Medic'], changes: 'Kuro watched as Medic spent two MP.' },
    ]) {
      const queue = [
        reply('', call('sync', 'sheet_ai', args)), reply('## Medic\nVitals:\nMP: 118/120\nFocus: 12/20\n## Alex\nMoney:\nGold: 0\n## Kuro\nMoney:\nGold: 0'),
        reply('The light fades.'),
      ];
      const result = await runTurn(s, settings, 'Wait.', async () => queue.shift()!);
      if (!result.ok) throw new Error('Auxiliary mode failed');
      expect(result.requests.map(r => r.purpose)).toEqual(['narration', 'sheets', 'narration']);
      const aux = result.requests[1]!.body.messages.at(-1)?.content;
      expect(aux).toContain('## Iria');
      expect(aux).toContain('Iria: sheet edited by hand');
      expect(aux).not.toMatch(/## Alex|## Kuro|## Arlan|Gold: 13|HP: 77|Focus: 17|HP: 11|Kuro: sheet edited by hand/);
      expect(result.story.sheets!.manualFixes).toEqual(['Kuro: sheet edited by hand']);
      expect(result.requests[2]!.body.messages.at(-1)?.content).toContain('MP: 118/120');
      expect(result.requests[2]!.body.messages.at(-1)?.content).not.toMatch(/Focus|Flask|Gold|HP:/);
      expect(result.story.sheets!.history.map(c => c.sheetName)).toEqual(['Iria']);
    }
  });
});

describe('native tools before narration', () => {
  it('keeps a stable catalogue, forwards full reasoning and IDs in order, and commits only the final version', async () => {
    const s = ledger();
    const first = preview(s, 'Cross.');
    expect(first.provider).toEqual({ require_parameters: true });
    expect(first.messages.at(-1)?.content).toContain('Someone claims the ferry');
    expect(JSON.stringify(first)).not.toMatch(/may sail|private author note|player teaser/);
    const signed = [{ type: 'reasoning.encrypted', data: 'opaque-payload' }];
    const dice = { notation: '1d20', check: 'Cross', target: 11 };
    const queue = [
      { ...reply('', call('a', 'roll_dice', dice), call('b', 'read_codex', { phrase: 'Someone claims the ferry' })), reasoningDetails: signed },
      { ...reply('', call('c', 'update_codex', { slug: 'toll', content: 'Paid' }), call('d', 'roll_dice', dice)),
        reasoning: 'display only', replayReasoning: ' exact replay ', reasoningField: 'reasoning_content' as const },
      reply('The ferry casts off.'),
    ];
    const bodies: ChatBody[] = [];
    const result = await runTurn(s, settings, 'Cross.', async body => { bodies.push(body); return queue.shift()!; });
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(bodies).toHaveLength(3);
    expect(bodies.every(b => JSON.stringify(b.tools) === JSON.stringify(first.tools))).toBe(true);
    expect(bodies[2]!.messages.slice(0, bodies[1]!.messages.length)).toEqual(bodies[1]!.messages);
    expect(bodies[2]!.messages.slice(-6)).toMatchObject([
      { role: 'assistant', reasoning_details: signed }, { role: 'tool', tool_call_id: 'a' },
      { role: 'tool', tool_call_id: 'b', content: expect.stringContaining('Only You may sail.') },
      { role: 'assistant', reasoning_content: ' exact replay ' }, { role: 'tool', tool_call_id: 'c' },
      { role: 'tool', tool_call_id: 'd', content: expect.stringContaining('Already handled') },
    ]);
    // NanoGPT drops `reasoning` from the messages it receives, so there it always travels as `reasoning_content`.
    const shown = { ...reply('', call('e', 'roll_dice', dice)), reasoning: 'Her plan' };
    for (const [url, field] of [[NANOGPT_BASE_URL, 'reasoning_content'], [OPENROUTER_BASE_URL, 'reasoning']] as const) {
      expect(toolContinuation(shown, shown.toolCalls!, url)).toMatchObject({ [field]: 'Her plan' });
    }
    expect(result.turn.receipts?.filter(r => r.rolls)).toHaveLength(1);
    expect(result.turn.narration).toBe('The ferry casts off.');
    expect(result.turn.stats).toMatchObject({ toolCalls: 4, rounds: 3 });
    const loaded = hydrateStory(JSON.parse(JSON.stringify(result.story)))!;
    expect(loaded.codex[0]).toMatchObject({ consumed: true, revealed: true });
    expect(loaded.turns.at(-1)?.receipts).toEqual(result.turn.receipts);
    const next = preview(loaded, 'Leave.');
    expect(prefixHash(next)).toBe(prefixHash(first));
    expect(JSON.stringify(next)).toContain('Paid');
    expect(JSON.stringify(next)).not.toMatch(/Unpaid|may sail|opaque-payload|exact replay|Someone claims the ferry/);
    const reroll = await retryLast(loaded, settings, async () => reply('We wait.'));
    if (!reroll.ok) throw new Error('retry failed');
    expect(reroll.story.codex[1]?.content).toBe('Unpaid');
    expect(reroll.story.codex[0]?.revealed).toBe(false);
    const selected = selectSwipe(reroll.story, 1, 0)!;
    expect(selected.codex[1]?.content).toBe('Paid');
    expect(undoLast(selected)?.codex[1]?.content).toBe('Unpaid');
    expect(forkStoryAtTurn(selected, 0)?.codex[0]?.revealed).toBe(false);
    expect(deleteFrom(selected, 1)?.codex[1]?.content).toBe('Unpaid');
    const metrics = buildTelemetryEntry({ requests: result.requests, level: 'metrics', label: 'Turn', kind: 'action', wallMs: 2, prefixHash: null, firstDiff: null });
    expect(metrics.rounds[1]?.toolCalls?.[1]).toEqual({ name: 'roll_dice', ok: false });
    expect(JSON.stringify(metrics)).not.toMatch(/may sail|opaque-payload|Unpaid|exact replay/);
  });

  it('lets a LIVE entry grow as long as it needs, and keeps the change through a save', async () => {
    const s = ledger(), content = `Paid. ${'Another line of the ledger. '.repeat(2000)}`.trim();
    const queue = [reply('', call('a', 'update_codex', { slug: 'toll', content })), reply('The clerk closes the book.')];
    const r = await runTurn(s, settings, 'Pay.', async () => queue.shift()!);
    if (!r.ok) throw new Error(JSON.stringify(r));
    const back = hydrateStory(JSON.parse(JSON.stringify(r.story)))!;
    expect(back.codex[1]!.content).toBe(content);
    expect(back.turns.at(-1)!.receipts).toMatchObject([{ tool: 'update_codex', ok: true }]);
  });

  it('denies suppressed, read-only and unregistered calls without executing any legacy tools', async () => {
    const s = ledger();
    s.codex[1]!.callWhen = 'Track the fare';
    s.codex[1]!.pinned = false;
    s.codex[1]!.writable = false;
    const queued = [
      reply('', call('a', 'read_codex', { slug: 'writ' }), call('b', 'read_codex', { slug: 'toll' }),
        call('c', 'update_codex', { slug: 'toll', content: 'Paid' }), call('d', 'edit_sheets', {})),
      reply('The dream fades.'),
    ];
    const result = await runTurn(s, settings, 'A dream', async () => queued.shift()!);
    if (!result.ok) throw new Error('tool feedback failed');
    expect(result.turn.receipts?.map(r => r.ok)).toEqual([false, true, false, false]);
    expect(JSON.stringify(result.requests[1]!.body)).not.toContain('may sail');
    expect(result.story.codex).toEqual(s.codex);
    s.packs!.codex = false;
    expect(preview(s, 'A dream').tools?.map(t => t.function.name)).toEqual(['roll_dice']);
    s.packs!.narratorTools = false;
    expect(preview(s, 'Cross.').tools).toBeUndefined();
  });

  it('treats text before a call as a draft, keeps a finished passage and offers its late calls again', async () => {
    const s = ledger();
    const write = call('w', 'update_codex', { slug: 'toll', content: 'Paid' });
    for (const streamed of [true, false]) {
      const queue = [reply(streamed ? '' : 'Let me settle the toll first.', write), reply('We left.')];
      const r = await runTurn(s, settings, 'Go', async (_body, _signal, onDelta) => {
        if (streamed && queue.length === 2) onDelta?.({ content: 'Let me settle the toll first.' });
        return queue.shift()!;
      });
      if (!r.ok) throw new Error('A preamble lost the turn');
      expect(r.turn.narration).toBe('We left.');
      expect(r.story.codex[1]?.content).toBe('Paid');
    }
    s.play!.notes = true;
    const passage = 'The ferry leaves at dusk.\n<notes>Mind the tide.</notes>';
    const late = await runTurn(s, settings, 'Go', async () => reply(passage, write));
    if (!late.ok) throw new Error('A late call lost the passage');
    expect(late.requests).toHaveLength(1);
    expect(late.turn.narration).toBe(passage);
    expect(late.turn.receipts).toMatchObject([{ ok: false, code: 'late_call' }]);
    expect(late.story.codex[1]?.content).toBe('Unpaid');
    const saved = hydrateStory(structuredClone(late.story))!;
    expect(preview(saved, 'Next').messages.at(-1)?.content).toMatch(/did not run:\nupdate_codex .*Paid/);
    s.play!.notes = false;
    let attempts = 0;
    const r = await runTurn(s, settings, 'Go', async () => attempts++ === 0 ? reply('', write) : { aborted: true });
    expect(r).toMatchObject({ ok: false, aborted: true });
    const notes = [reply('', write), reply('<notes>Plan a scene.</notes>')];
    const incomplete = await runTurn(s, settings, 'Go', async () => notes.shift()!);
    expect(incomplete).toMatchObject({ ok: false, aborted: false, message: expect.stringContaining('only private notes') });
    expect(s.codex[1]?.content).toBe('Unpaid');
  });

  it('carries the same functions on Extend and OOC so the provider keeps its cache, but lets nobody call them', async () => {
    const s = party();
    s.packs!.narratorTools = true;
    const turn = preview(s, 'Go');
    const extend = buildRequest(s, settings, '', { continue: true });
    if (!extend.ok) throw new Error(extend.reason);
    for (const body of [extend.body, preview(s, '[OOC: clarify]')]) {
      expect([body.messages[0], body.tools, body.provider, body.tool_choice]).toEqual([turn.messages[0], turn.tools, turn.provider, 'none']);
      expect(body.messages.at(-1)?.content).not.toMatch(/Codex directory|only the calls/);
    }
    // These would take the functions as permission to call them.
    for (const other of [{ model: 'moonshotai/kimi-k3' }, { baseUrl: OPENCODE_BASE_URL }]) {
      const b = buildRequest(s, { ...settings, ...other }, '[OOC: clarify]');
      if (!b.ok) throw new Error(b.reason);
      for (const key of ['tools', 'tool_choice', 'provider']) expect(b.body).not.toHaveProperty(key);
    }
    const answer = await runTurn(s, settings, '[OOC: clarify]', async () => reply('She is wary.', call('u', 'update_sheets', { changes: [gold] })));
    if (!answer.ok) throw new Error('The answer was lost');
    expect(answer.turn.narration).toBe('She is wary.');
    expect(answer.turn.receipts).toBeUndefined();
    expect(answer.story.sheets?.list.map(x => x.text)).toEqual(s.sheets?.list.map(x => x.text));
    expect(answer.story.sheets?.readToTurn).toBe(s.sheets?.readToTurn);
    const bodies: ChatBody[] = [];
    const refused = await runTurn(s, settings, '[OOC: clarify]', async body => {
      bodies.push(body);
      return body.tools ? { ok: false, error: { code: 'upstream_error', message: 'The provider returned HTTP 400.', upstreamStatus: 400, detail: 'tool_choice "none" is not supported' } } : reply('Yes.');
    });
    expect(refused.ok && [refused.turn.narration, refused.requests.length]).toEqual(['Yes.', 1]);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual({ ...bodies[0], tools: undefined, tool_choice: undefined, provider: undefined });
  });

  it('tells Retry+ which changes were undone, and keeps the rolls of the rewritten scene', async () => {
    const s = party();
    s.packs!.narratorTools = true;
    s.play!.notes = true;
    const passage = 'She takes the coin.\n<notes>Leave at dusk.\nScene cast: ["Iria", "Kuro"]</notes>';
    const queue = [
      reply('', call('r', 'roll_dice', { check: 'Haggle', notation: '1d20+2', target: 9 })),
      reply('', call('u', 'update_sheets', { changes: [gold, { ...gold, line: 'Nothing: here', section: 'Nowhere' }] })), reply(passage),
      reply('', call('v', 'update_sheets', { changes: [{ ...gold, line: 'Gold: 6' }] })), reply(passage.replace('takes', 'refuses')),
    ];
    const bodies: ChatBody[] = [];
    const send: Transport = async body => { bodies.push(body); return queue.shift()!; };
    const first = await runTurn(s, settings, 'Pay.', send);
    if (!first.ok) throw new Error(first.aborted ? 'stopped' : first.message);
    expect(String(bodies[0]!.messages.at(-1)?.content)).toMatch(/If this turn changes a sheet, changes or needs a Codex entry or needs a roll, answer now with only the calls[^\]]*\]$/);
    const again = await retryLast(first.story, settings, send, 'She is wary.');
    if (!again.ok) throw new Error(again.aborted ? 'stopped' : again.message);
    const [version, order] = bodies[3]!.messages.slice(-2).map(m => String(m.content));
    expect(version).toBe('She takes the coin.\n<notes>\nLeave at dusk.\nScene cast: ["Iria","Kuro"]\n</notes>');
    expect(order).toMatch(/Direction: She is wary\.\][\s\S]*Haggle: 1d20\+2[\s\S]*undone now[\s\S]*update_sheets \{.*Gold: 5[\s\S]*only the calls/);
    expect(bodies[3]!.messages.at(-3)?.content).toContain('Gold: 7');
    expect(again.turn.receipts?.map(r => [r.id, r.tool])).toEqual([['1', 'roll_dice'], ['2', 'update_sheets']]);
    expect(again.turn.receipts?.[0]?.rolls).toEqual(first.turn.receipts?.[0]?.rolls);
    expect(again.story.sheets?.list.find(x => x.name === 'Kuro')?.text).toContain('Gold: 6');
    expect(again.turn.sceneCast?.castIds).toHaveLength(2);
    // Many rolls plus a full round of calls still fit in one saved turn.
    const crowded = structuredClone(first.story);
    const die = crowded.turns.at(-1)!.receipts!.find(r => r.rolls)!;
    crowded.turns.at(-1)!.receipts = Array.from({ length: 8 }, (_, i) => ({ ...die, id: String(i + 1) }));
    let left = 60;
    const busy = await retryLast(crowded, settings, async body => body.tool_choice === 'none' ? reply(passage)
      : reply('', ...Array.from({ length: Math.min(10, left) }, () => call(`m${left--}`, 'update_sheets', { changes: [{ ...gold, line: `Gold: ${left}` }] }))), 'Again.');
    if (!busy.ok) throw new Error(busy.aborted ? 'stopped' : busy.message);
    expect(busy.turn.receipts!.length).toBeLessThanOrEqual(64);
    expect(new Set(busy.turn.receipts!.map(r => r.id)).size).toBe(busy.turn.receipts!.length);
    expect(hydrateStory(structuredClone(busy.story))).not.toBeNull();
    const plain = await retryLast(first.story, settings, async body => { bodies.push(body); return reply(passage); });
    if (!plain.ok) throw new Error('retry failed');
    expect(JSON.stringify(bodies.at(-1))).not.toContain('undone now');
    expect(plain.turn.receipts).toBeUndefined();
  });

  it('survives repeated IDs and broken JSON, and ends an endless loop by asking for the passage', async () => {
    const s = ledger();
    const raw = (id: string, name: string, args: string): ToolCall => ({ id, type: 'function', function: { name, arguments: args } });
    const queue = [
      reply('', raw('call_0', 'roll_dice', '```json\n{"check":"Jump","notation":"1d20+3","modifier":3,}\n```'), raw('call_0', 'read_codex', '{oops')),
      reply('', raw('', 'read_codex', '{"slug":"nowhere"}')), reply('We land.'),
    ];
    const run = await runTurn(s, settings, 'Someone claims the ferry', async () => queue.shift()!);
    if (!run.ok) throw new Error('Provider quirks lost the turn');
    const sent = run.requests.at(-1)!.body.messages;
    const ids = sent.flatMap(m => m.role === 'assistant' ? m.tool_calls ?? [] : []);
    expect(new Set(ids.map(c => c.id)).size).toBe(3);
    expect(sent.filter(m => m.role === 'tool').map(m => m.role === 'tool' && m.tool_call_id)).toEqual(ids.map(c => c.id));
    for (const c of ids) expect(() => JSON.parse(c.function.arguments)).not.toThrow();
    expect(run.turn.receipts?.[0]?.rolls?.[0]?.modifier).toBe(3);
    expect(answers(run.requests.at(-1)!.body).join()).toMatch(/not valid JSON[\s\S]*Available slugs: toll, writ|not valid JSON[\s\S]*Available slugs: writ, toll/);

    let rounds = 0;
    const loop = await runTurn(s, settings, 'Go', async body => body.tool_choice === 'none' ? reply('Enough.') : reply('', raw(`c${rounds++}`, 'read_codex', '{"slug":"nowhere"}')));
    expect(loop.ok && loop.turn.narration).toBe('Enough.');
    expect(rounds).toBe(4);
    const stubborn = await runTurn(s, settings, 'Go', async () => reply('', raw(`d${rounds++}`, 'read_codex', '{"slug":"nowhere"}')));
    expect(stubborn).toMatchObject({ ok: false, message: expect.stringContaining('instead of writing') });
    // What the pack card promises is what a turn that keeps finding things to roll really costs.
    let n = 0;
    const busy = await runTurn(s, settings, 'Go', async body => body.tool_choice === 'none' ? reply('Enough.') : reply('', call(`r${n}`, 'roll_dice', { check: `Check ${n++}`, notation: '1d20' })));
    expect(EXPANSION_PACKS.find(p => p.id === 'narratorTools')?.callsNote).toContain(`up to ${busy.requests.length - 1}`);
  });

  it('uses the separate Sheet AI across off-scene sheets, without returning their private text or double billing', async () => {
    const parsed = parseStoryImport(JSON.stringify({ format: 'sillynexus.story', version: 3, story: {
      title: 'Port', premise: 'A rough harbour.', opening: 'Dawn.', packs: { theatre: false },
      play: { sheets: { enabled: true, updates: 'narrator', model: 'clerk' } },
      cast: [
        { name: 'Ada', isPlayer: true, sheet: 'Money:\nGold: 9' },
        { name: 'Mina', cover: 'mina.png', sheet: 'Money:\nGold: 2\n!Gems: 10', sheetOptions: { send: 'never' } },
        { name: 'Rin', cover: 'rin.png', sheet: 'Vitals:\nHP: 12/14', sheetOptions: { aiUpdates: false } },
      ],
    } }), new Map([['mina.png', 'a'.repeat(32)], ['rin.png', 'b'.repeat(32)]]));
    if (!parsed.ok) throw new Error(parsed.errors.join('; '));
    const s = parsed.stories[0]!;
    const responses = [
      { ...reply('', call('s', 'sheet_ai', { changes: 'Ada paid Mina one gold.' }), call('s2', 'sheet_ai', { changes: 'Ada paid Mina one gold.' })), reasoning: 'before the update' },
      reply('## Ada\nMoney:\nGold: 8\n## Mina\nMoney:\nGold: 3\nGems: 0\n## Rin\nVitals:\nHP: 9/14'),
      reply('A coin changes hands.'),
    ];
    const transport: Transport = async () => responses.shift()!;
    const result = await runTurn(s, settings, 'Pay her.', transport);
    if (!result.ok) throw new Error('Failed to call Sheet AI');
    const [first, clerk, last] = result.requests;
    expect(first!.body.tools?.map(t => t.function.name)).toEqual(['sheet_ai']);
    expect(clerk!.body.model).toBe('clerk');
    expect(clerk!.body.tools).toBeUndefined();
    expect(JSON.stringify(clerk!.body)).toContain('Gems: 10');
    expect(JSON.stringify(clerk!.body)).not.toContain('HP: 12');
    expect(last!.body.messages.at(-3)).toMatchObject({ role: 'assistant', reasoning: 'before the update' });
    expect(JSON.stringify(last!.body)).not.toContain('Gems: 10');
    expect(result.story.sheets!.list.map(sh => sh.text)).toEqual(['Money:\nGold: 8', 'Money:\nGold: 3\n!Gems: 10', 'Vitals:\nHP: 12/14']);
    expect(shouldAutoRunSheetAi(result.story)).toBe(false);
    expect(result.turn.stats).toMatchObject({ rounds: 3, costUsd: 0.003 });
    expect(result.turn.rounds.map(r => r.purpose)).toEqual(['narration', 'sheets', 'narration']);
    expect(recordSpend(undefined, 0, result.requests)).toMatchObject({ narration: { requests: 2 }, sheets: { requests: 1 } });
    expect(undoLast(result.story)?.sheets?.history).toEqual([]);
    expect(undoLast(result.story)?.sheets?.list[0]!.text).toContain('Gold: 9');
    const other = await retryLast(result.story, settings, async () => reply('She waives the fee.'));
    if (!other.ok) throw new Error('Could not retry a turn with Sheet AI');
    expect(other.story.sheets?.history).toEqual([]);
    expect(other.story.sheets?.list[0]?.text).toContain('Gold: 9');
    const restored = selectSwipe(hydrateStory(structuredClone(other.story))!, 1, 0)!;
    expect(restored.sheets?.list[0]?.text).toContain('Gold: 8');
    expect(restored.sheets?.history).toEqual(result.story.sheets?.history);
    expect(restored.turns.at(-1)?.rounds.map(r => r.purpose)).toEqual(['narration', 'sheets', 'narration']);
  });
});
