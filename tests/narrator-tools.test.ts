import { describe, expect, it } from 'vitest';
import { createSampleStory } from './fixtures.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { newCharacter } from '../src/core/factory.ts';
import { OPENROUTER_BASE_URL } from '../src/core/endpoint.ts';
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
    expect(first.messages[0]?.content).toContain('recurring NPC');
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
    expect(preview(s, 'Hold.').tools?.map(t => t.function.name)).toEqual(['update_sheets']);
  });

  it('creates linked and standalone recurring characters in the same batch as edits, with no automatic presence', async () => {
    const s = party();
    const pilot = newCharacter({ name: 'Nia Vale', context: { aliases: ['Pilot'] } });
    s.cast.push(pilot);
    const batch = call('party', 'update_sheets', {
      create: ['Pilot', 'Mara'],
      changes: [
        mp, { character: 'Nia Vale', section: 'Vitals', line: 'HP: 7/9' },
        { character: 'Pilot', section: 'Inventory', line: 'Rope x2' },
        { character: 'Mara', section: 'Spells', line: 'Mist (I): 2 MP' },
      ],
    });
    const queue = [reply('', batch), reply('Mara walks in.\n<notes>Scene cast: ["Mara"]</notes>')];
    const run = await runTurn(s, settings, 'Wait.', async () => queue.shift()!);
    if (!run.ok) throw new Error('Failed to create sheets');
    expect(run.requests.map(r => r.purpose)).toEqual(['narration', 'narration']);
    expect(run.turn.receipts?.[0]?.ok).toBe(true);
    const feedback = run.requests[1]!.body.messages.at(-1)!.content;
    expect(feedback).toContain('MP: 118/120');
    expect(feedback).toContain('## Nia Vale (created)\nVitals → HP: 7/9\nInventory → Rope x2');
    expect(feedback).toContain('## Mara (created)\nSpells → Mist (I): 2 MP');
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
    const cancelled = [reply('', batch), { aborted: true as const }];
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
      const queue = [reply('', call('party', 'update_sheets', { create: [name], changes: [
        gold, ...(name === 'Newcomer' ? [] : [{ character: name, section: 'Vitals', line: 'HP: 7/9' }]),
      ] })), reply('The tide turns.')];
      const run = await runTurn(s, settings, 'Wait.', async () => queue.shift()!);
      if (!run.ok) throw new Error('Narration failed');
      expect(run.turn.receipts?.[0]?.ok, name).toBe(false);
      expect(run.story.sheets!.list.map(sh => sh.text)).toEqual(s.sheets!.list.map(sh => sh.text));
      if (name === 'Disabled') expect(run.requests[0]!.body.tools![0]!.function.parameters.properties).not.toHaveProperty('create');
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
    expect(first!.body.tools?.map(t => t.function.name)).toEqual(['update_sheets']);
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

  it('refuses the whole batch on ambiguous, hidden, locked, unavailable or relative edits', async () => {
    const s = party();
    for (const invalid of [
      { ...mp, character: 'Twin' }, { ...mp, character: 'Stranger' }, { ...mp, character: 'Arlan' },
      { ...mp, line: 'Focus: 0/20' }, { ...mp, line: 'HP: 1/8' }, { ...mp, section: 'Money', line: 'Gold: 0' },
      { ...mp, line: 'MP: -2' }, { ...mp, line: 'MP: 120/120 => 118/120' }, { ...mp, line: 'MP: 1\nHP: 7' },
      { ...mp, section: 'Notes', line: 'Something new' }, { ...gold, character: 'Kuro', line: 'Gold: 2' },
    ]) {
      const queue = [reply('', call('edit', 'update_sheets', { changes: [gold, invalid] })), reply('Still waiting.')];
      const run = await runTurn(s, settings, 'Nothing.', async () => queue.shift()!);
      if (!run.ok) throw new Error('No feedback');
      expect(run.turn.receipts?.[0]?.ok, JSON.stringify(invalid)).toBe(false);
      expect(run.requests.at(-1)!.body.messages.at(-1)?.content).not.toMatch(/Focus|HP: 77|MP: 120|Gold: 50/);
      expect(run.story.sheets!.list.map(sh => sh.text)).toEqual(s.sheets!.list.map(sh => sh.text));
      expect(run.story.sheets!.history).toEqual([]);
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

  it('discards all staged edits on a stop, provider failure or mixed request and never repeats a batch', async () => {
    const s = party(), original = structuredClone(s);
    const batch = call('edit', 'update_sheets', { changes: [mp, gold] });
    for (const finish of [{ aborted: true as const }, { ok: false as const, error: { code: 'timeout', message: 'Test' } },
      reply('Too late.', batch), { ...reply('Partial.'), finishReason: 'length' },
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
    expect(run.turn.receipts?.map(r => r.ok)).toEqual([true, false]);
    expect(run.story.sheets?.list[1]?.text).toContain('MP: 118/120');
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

  it('does not run calls alongside prose or after streamed prose, and rolls back a failed final round', async () => {
    const s = ledger();
    const write = call('w', 'update_codex', { slug: 'toll', content: 'Paid' });
    for (const streamed of [true, false]) {
      const r = await runTurn(s, settings, 'Go', async (_body, _signal, onDelta) => {
        if (streamed) onDelta?.({ content: 'We left.' });
        return reply(streamed ? '' : 'We left.', write);
      });
      expect(r.ok).toBe(false);
      expect(r.requests).toHaveLength(1);
      expect(r.requests[0]!.receipts).toBeUndefined();
    }
    let attempts = 0;
    const r = await runTurn(s, settings, 'Go', async () => attempts++ === 0 ? reply('', write) : { aborted: true });
    expect(r).toMatchObject({ ok: false, aborted: true });
    const notes = [reply('', write), reply('<notes>Plan a scene.</notes>')];
    const incomplete = await runTurn(s, settings, 'Go', async () => notes.shift()!);
    expect(incomplete).toMatchObject({ ok: false, aborted: false, message: expect.stringContaining('only private notes') });
    expect(s.codex[1]?.content).toBe('Unpaid');
    expect(preview(s, '[OOC: clarify]').tools).toBeUndefined();
    const extend = buildRequest(s, settings, '', { continue: true });
    expect(extend.ok && extend.body.tools).toBeUndefined();
  });

  it('uses the separate Sheet AI once across off-scene sheets, without returning their private text or double billing', async () => {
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
      { ...reply('', call('s', 'sheet_ai', { changes: 'Ada paid Mina one gold.' }), call('s2', 'sheet_ai', { changes: 'Spend one more.' })), reasoning: 'before the update' },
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
