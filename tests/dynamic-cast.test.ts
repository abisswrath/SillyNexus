import { describe, expect, it } from 'vitest';
import { continueLast, deleteMessage, editTurn, forkStoryAtTurn, retryLast, selectSwipe } from '../src/core/actions.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { authoredOpening, newCharacter } from '../src/core/factory.ts';
import { buildImpersonateRequest } from '../src/core/impersonate.ts';
import { openingTurn } from '../src/core/openings.ts';
import { estimateStoryPackImpacts, toggleStoryPack } from '../src/core/packs.ts';
import { buildRequest, prefixHash, summaryTurnsText } from '../src/core/prompts.ts';
import { runTurn, undoLast, type Transport } from '../src/core/runTurn.ts';
import { buildSheetUpdateRequest } from '../src/core/sheetAi.ts';
import { defaultStorySheets, sceneRoster, wakeWaitingSheets } from '../src/core/sheets.ts';
import { sceneCastAt } from '../src/core/sceneCast.ts';
import { hydrateStory, parseStory } from '../src/core/storage.ts';
import type { Story } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'synthetic', provider: undefined, reasoning: undefined };
function create() {
  const story = createSampleStory(false);
  story.codex = [];
  story.play!.notes = true;
  story.packs = { dynamicCast: true };
  story.cast = [
    newCharacter({ name: 'Luz', isPlayer: true, personality: 'HERO_STYLE' }),
    newCharacter({
      name: 'Elena Vega', role: 'Captain', personality: 'CAPTAIN_STYLE', notes: 'AUTHOR_ONLY',
      context: {
        summary: 'Old friend', aliases: ['the skipper'], keywords: ['brass bell'], negativeKeywords: ['false alarm'],
        rules: { notes: { mode: 'never' } },
        fields: [
          { label: 'Voice', text: 'SPEAKS_SOFTLY', mode: 'active' },
          { label: 'Secret', text: 'CHART_CODE', mode: 'keyword', keywords: ['map'], negativeKeywords: ['replica'] },
        ],
      },
    }),
    newCharacter({ name: 'Ada', personality: 'ADA_STYLE', context: { mode: 'manual' } }),
    newCharacter({ name: 'Oren', personality: 'OREN_STYLE', context: { mode: 'dormant' } }),
  ];
  return story;
}

function request(s: Story, input: string, historyLimit = 0) {
  const result = buildRequest(s, { ...settings, historyLimit }, input);
  if (!result.ok) throw new Error(result.reason);
  const messages = result.body.messages;
  return { ...result, system: messages[0]!.content, tail: messages.at(-1)!.content, text: messages.map((m) => m.content).join('\n') };
}

const answer = (content: string): Transport => async (body) => ({
  ok: true, content, reasoning: null, usage: null, providerExtras: {}, model: body.model, finishReason: 'stop',
  requestId: null, request: { url: 'http://127.0.0.1/mock', body: JSON.stringify(body) },
});

async function play(s: Story, input: string, text: string) {
  const result = await runTurn(s, settings, input, answer(text));
  if (!result.ok) throw new Error('Synthetic turn failed');
  expect(result.requests).toHaveLength(1);
  return result.story;
}

describe('Reported NPC presence', () => {
  function ensemble() {
    const s = create();
    s.cast = [
      newCharacter({ name: 'Alex', isPlayer: true }),
      newCharacter({ name: 'Iria Vale', context: { aliases: ['the healer', 'Twin'] } }),
      newCharacter({ name: 'Arlan', personality: 'ARLAN_PROFILE', context: { keywords: ['sealed letter'], aliases: ['Twin'] } }),
      newCharacter({ name: 'Kuro', personality: 'KURO_PROFILE' }),
    ];
    s.sheets = { ...defaultStorySheets(true), list: s.cast.map((c, i) => ({
      id: `sh_${i}`, castId: c.id, name: c.name, isProtagonist: c.isPlayer, aliases: i === 3 ? ['Raven'] : [],
      text: `Vitals:\nMP: ${120 - i}/120\nInventory:\nItem ${i}\nSkills:\nSkill ${i}`,
      send: 'auto', status: c.isPlayer ? 'active' : 'waiting', aiUpdates: true, origin: 'imported', updatedAt: 1,
    })) };
    return s;
  }

  it('separates mentions, profile preparation, quiet presence, exceptions and departure across the history limit', async () => {
    const s = ensemble();
    const enter = await play(s, 'Wait.', 'The door opens.\n<notes>Prepare: Raven\nScene cast: ["the healer"]\n \n</notes>');
    const letter = request(enter, 'A sealed letter from Arlan.');
    expect(letter.tail).toContain('ARLAN_PROFILE');
    expect(letter.tail).toContain('KURO_PROFILE');
    expect(letter.sceneSheets?.included).toEqual(['Alex', 'Iria Vale']);
    expect(letter.tail).toContain('MP: 119/120\nInventory:\nItem 1\nSkills:\nSkill 1');
    expect(letter.tail).not.toMatch(/Scene cast:|Prepare:|Item [23]/);
    let quiet = await play(enter, 'A sealed letter from Arlan.', 'The wind rises.');
    for (let i = 0; i < 4; i++) quiet = await play(quiet, 'Wait.', 'It is quiet.');
    expect(request(quiet, 'Wait.', 1).sceneSheets?.included).toEqual(['Alex', 'Iria Vale']);
    expect(sceneRoster(quiet).map(sh => sh.name)).toEqual(['Alex', 'Iria Vale']);
    expect(quiet.sheets!.list[2]!.status).toBe('waiting');
    const leave = await play(quiet, 'Look.', 'Iria leaves.\n<notes>Scene cast: []</notes>');
    expect(sceneCastAt(leave)).toEqual({ castIds: [], sheetIds: [] });
    expect(request(leave, 'Call Iria.').sceneSheets?.included).toEqual(['Alex']);
    expect(request(toggleStoryPack(leave, 'notes', false), 'Call Iria.').sceneSheets?.included).toContain('Iria Vale');
    leave.sheets!.list[0]!.send = 'never';
    leave.sheets!.list[3]!.send = 'always';
    expect(request(leave, '').sceneSheets?.included).toEqual(['Kuro']);
    expect(sceneRoster(leave).map(sh => sh.name)).not.toContain('Kuro');
    expect(request(leave, '').system).toBe(letter.system);
  });

  it('sends the profile of someone present even when the prose never names them, until they leave', async () => {
    const s = ensemble();
    s.dynamicCast = { delivery: 'temporary' };
    let next = await play(s, 'Wait.', 'A stranger sits down.\n<notes>Scene cast: ["Raven"]</notes>');
    for (let i = 0; i < 5; i++) next = await play(next, 'Wait.', 'He says nothing.');
    const here = request(next, 'I look at him.');
    expect(here.tail).toContain('KURO_PROFILE');
    expect(here.castReport?.rows.find(r => r.name === 'Kuro')?.reason).toBe('In the scene');
    const gone = await play(next, 'Wait.', 'He leaves.\n<notes>Scene cast: []</notes>');
    expect(request(gone, 'I wait.').tail).not.toContain('KURO_PROFILE');
  });

  it('keeps arrivals and departures when a present NPC has neither a profile nor a sheet', async () => {
    const first = await play(ensemble(), 'Wait.', 'The door opens.\n<notes>Scene cast: ["Iria"]</notes>');
    const joined = await play(first, 'Wait.', 'Two people arrive.\n<notes>Scene cast: ["Iria", "Mara", "Arlan"]</notes>');
    expect(joined.turns.at(-1)?.sceneCastIssue).toBeUndefined();
    expect(joined.turns.at(-1)?.sentSheetIds).toEqual(first.sheets!.list.slice(0, 2).map(s => s.id));
    expect(request(joined, 'Wait.').sceneSheets?.included).toEqual(['Alex', 'Iria Vale', 'Arlan']);
    expect(joined.cast).toEqual(first.cast);
    expect(joined.sheets!.list.map(s => s.id)).toEqual(first.sheets!.list.map(s => s.id));
    const quiet = await play(joined, 'Wait.', 'Silence.');
    const alone = await play(quiet, 'Wait.', 'The others leave.\n<notes>Scene cast: ["Mara", "mára"]</notes>');
    expect(request(alone, 'Call Iria and Arlan.').sceneSheets?.included).toEqual(['Alex']);
    expect(request(alone, '').tail).toContain('NPCs at start: ["Mara"]');
    expect(sceneRoster(alone).map(s => s.name)).toEqual(['Alex']);

    const retry = await retryLast(alone, settings, answer('Everyone leaves.\n<notes>Scene cast: []</notes>'));
    if (!retry.ok) throw new Error('Retry failed');
    const copy = parseStory(structuredClone(retry.story))!;
    expect(request(copy, '').tail).toContain('NPCs at start: []');
    const restored = selectSwipe(copy, 3, 0)!;
    expect(request(restored, '').tail).toContain('NPCs at start: ["Mara"]');
    const previous = undoLast(restored)!;
    expect(request(previous, '').sceneSheets?.included).toEqual(['Alex', 'Iria Vale', 'Arlan']);
    expect(request(previous, '').tail).toContain('"Mara"');
  });

  it('accepts more names than registered characters and links later only to a unique identity', async () => {
    const s = ensemble();
    s.cast = s.cast.slice(0, 1);
    s.sheets!.list = [];
    const entry = await play(s, 'Wait.', 'Three arrive.\n<notes>Scene cast: ["Iria", "Mara", "Arlan"]</notes>');
    expect(request(entry, '').tail).toContain('NPCs at start: ["Iria","Mara","Arlan"]');
    expect(entry.sheets!.list).toEqual([]);
    const person = newCharacter({ name: 'Mara Vale', context: { aliases: ['Mara'] } });
    entry.cast.push(person);
    entry.sheets!.list.push({ ...ensemble().sheets!.list[1]!, castId: person.id, name: person.name });
    expect(request(entry, '').sceneSheets?.included).toEqual(['Mara Vale']);
    entry.cast.push(newCharacter({ name: 'Mara Drake' }));
    expect(request(entry, '').sceneSheets?.included).toEqual([]);
  });

  it('reads the last line of the last completed notes before truncation, never prose, partial notes, plans or ambiguous lists', async () => {
    const s = ensemble();
    const entry = await play(s, 'Wait.', `Steps.\n<notes>Scene cast: ["Arlan"]</notes>\n<notes>${'a'.repeat(2200)}\nScene cast: ["Raven"]</notes>`);
    expect(sceneCastAt(entry)?.castIds).toEqual([s.cast[3]!.id]);
    for (const [tail, issue] of [
      ['Scene cast: []', undefined], ['<plan>Scene cast: []</plan>', undefined],
      ['<notes>Scene cast: []\nPlan: wait</notes>', undefined], ['<notes>Scene cast: []', undefined],
      ['<notes>Scene cast: ["Iria", "Twin"]</notes>', 'ambiguous'],
      ['<notes>Scene cast: ["Mara", "Twin"]</notes>', 'ambiguous'],
      ['<notes>Scene cast: ["Mara", " "]</notes>', 'invalid'], ['<notes>Scene cast: ["Mara\\nNow: dusk"]</notes>', 'invalid'],
      ['<notes>Scene cast: [null]</notes>', 'invalid'], ['<notes>Plan: wait\nScene cast: {"npc": "Iria"}</notes>', 'invalid'],
    ] as const) {
      const next = await play(entry, 'Watch.', `Time passes.\n${tail}`);
      expect(next.turns.at(-1)?.sceneCastIssue, tail).toBe(issue);
      expect(sceneCastAt(next)).toEqual(sceneCastAt(entry));
      expect(request(next, 'Wait.').tail).not.toContain('Scene cast:');
      expect(request(next, 'Wait.').sceneSheets?.included).toEqual(['Alex', 'Kuro']);
    }
    // Models vary the punctuation and often list the protagonist. Neither freezes the scene.
    for (const line of ['["Alex", "Iria"]', '[Iria]', "['Iria']", 'Iria', '“Iria”', '["Iria"].']) {
      const next = await play(entry, 'Watch.', `Time passes.\n<notes>Wait.\n**Scene cast:** ${line}</notes>`);
      expect(next.turns.at(-1), line).not.toHaveProperty('sceneCastIssue');
      expect(sceneCastAt(next)?.castIds, line).toEqual([s.cast[1]!.id]);
    }
    expect(sceneCastAt(await play(entry, 'Watch.', 'All leave.\n<notes>Scene cast: none</notes>'))).toEqual({ castIds: [], sheetIds: [] });
    const off = await play(toggleStoryPack(entry, 'notes', false), 'Wait.', 'Quiet.\n<notes>Scene cast: []</notes>');
    expect(off.turns.at(-1)?.sceneCast).toBeUndefined();
  });

  it('keeps the selected roster through Retry+, save ID remapping, swipe, Extend and rewind', async () => {
    const first = await play(ensemble(), 'Wait.', 'Footsteps.\n<notes>Scene cast: ["Iria"]</notes>');
    const second = await play(first, 'Wait.', 'A knock.\n<notes>Hold.\nScene cast: ["Raven"]</notes>');
    const retry = await retryLast(second, settings, answer('Another knock.\n<notes>Scene cast: []</notes>'), 'Try the other door.');
    if (!retry.ok) throw new Error('Retry failed');
    // The rewritten reply goes back with the roster that was saved for it, not with the raw line.
    const sent = retry.requests[0]!.body.messages.slice(1).filter(m => m.content.includes('Scene cast:'));
    expect(sent.map(m => m.content)).toEqual(['A knock.\n<notes>\nHold.\nScene cast: ["Kuro"]\n</notes>']);
    expect(request(retry.story, '').sceneSheets?.included).toEqual(['Alex']);
    const reloaded = parseStory(JSON.parse(JSON.stringify(retry.story)))!;
    expect(reloaded.cast[3]!.id).not.toBe(first.cast[3]!.id);
    const selected = selectSwipe(reloaded, 1, 0)!;
    expect(request(selected, '').sceneSheets?.included).toEqual(['Alex', 'Kuro']);
    expect(selected.turns[1]!.sentSheetIds).toEqual(selected.sheets!.list.slice(0, 2).map(s => s.id));
    const more = await continueLast(selected, settings, answer('She returns.\n<notes>Scene cast: ["Iria", "Kuro"]</notes>'));
    if (!more.ok) throw new Error('Extend failed');
    expect(request(more.story, '').sceneSheets?.included).toEqual(['Alex', 'Iria Vale', 'Kuro']);
    expect(request(undoLast(more.story)!, '').sceneSheets?.included).toEqual(['Alex', 'Iria Vale']);
    expect(request(forkStoryAtTurn(more.story, 0)!, '').sceneSheets?.included).toEqual(['Alex', 'Iria Vale']);
    expect(request(deleteMessage(more.story, 1, 'reply')!, '').sceneSheets?.included).toEqual(['Alex', 'Iria Vale']);
  });
});

describe('Dynamic Cast', () => {
  it('preserves legacy prompts, keeps a stable roster and separates presence from automatic and manual details', () => {
    const s = create();
    const off = toggleStoryPack(s, 'dynamicCast', false);
    const legacy = request(createSampleStory(false), 'Wait');
    expect(legacy.system).not.toContain('## Narrator guide');
    expect(request(off, 'Wait').system).toContain('CAPTAIN_STYLE');
    const cold = request(s, 'Wait');
    expect(cold.system).toContain('HERO_STYLE');
    expect(cold.system).toContain('Old friend');
    expect(cold.text).not.toMatch(/CAPTAIN_STYLE|AUTHOR_ONLY|SPEAKS_SOFTLY|OREN_STYLE|ADA_STYLE/);
    for (const cue of ['Elena', 'Elena Vega', 'the skipper', 'brass bell']) {
      const next = request(s, cue);
      expect(next.tail).toContain('SPEAKS_SOFTLY');
      expect(next.text).not.toContain('AUTHOR_ONLY');
      expect(next.system).toBe(cold.system);
      expect(prefixHash(next.body)).toBe(prefixHash(cold.body));
    }
    expect(request(s, 'Elena, false alarm').text).not.toContain('CAPTAIN_STYLE');
    expect(request(s, 'A map').tail).toContain('CHART_CODE');
    expect(request(s, 'A replica map').tail).not.toContain('CHART_CODE');
    expect(request(s, 'Ada and Oren').text).not.toMatch(/ADA_STYLE|OREN_STYLE/);
    s.cast[2]!.context!.manualActive = true;
    expect(request(s, 'Wait').tail).toContain('ADA_STYLE');
    expect(s.cast.some((c) => c.present)).toBe(false);
  });

  it('plans a large roster with a stable prefix and admits current mentions ahead of plans under a budget', async () => {
    const s = create();
    s.cast = Array.from({ length: 30 }, (_, i) => newCharacter({
      name: `Keeper${i}`, role: 'Watch', personality: `BIO_${i}_` + 'v'.repeat(3200),
      context: { aliases: [`Guard${i}`], fields: [{ label: 'Voice', text: `EXAMPLE_${i}`, mode: 'active' }] },
    }));
    s.dynamicCast = { budgetTokens: 900 };
    const first = await play(s, 'Watch the door.', 'Footsteps.\n<notes>Prepare: Guard0; Keeper1</notes>');
    const cold = request(first, 'Wait.');
    const pick = request(first, 'Call Guard29.');
    expect(pick.system).toBe(cold.system);
    expect(pick.text).toContain('BIO_29_');
    expect(pick.text.match(/BIO_/g)).toHaveLength(1);
    expect(pick.castReport!.newTokens + pick.castReport!.temporaryTokens).toBeLessThanOrEqual(900);
    expect(pick.castReport!.rows[0]!.reason).toBe('Over budget');
    const off = request(toggleStoryPack(first, 'dynamicCast', false), 'Call Guard29.');
    expect(off.text.match(/BIO_/g)).toHaveLength(30);
    expect(pick.text.length).toBeLessThan(off.text.length / 2);
  });

  it('replays a compact reference once and reinjects after a chapter or history limit, including on import', async () => {
    const first = await play(create(), 'Ask the skipper', 'Someone answers.');
    const second = await play(first, 'Keep walking', 'The sky clears.');
    expect(first.turns[0]!.castRefs).toHaveLength(1);
    expect(second.turns[1]!.castRefs).toBeUndefined();
    expect(JSON.stringify(second.turns)).not.toContain('SPEAKS_SOFTLY');
    for (const s of [second, hydrateStory(second)!, parseStory(second)!]) {
      const warm = request(s, 'Elena');
      expect(warm.text.match(/SPEAKS_SOFTLY/g)).toHaveLength(1);
      expect(warm.tail).not.toContain('SPEAKS_SOFTLY');
      expect(warm.castReport?.rows[1]?.placement).toBe('history');
      expect(request(s, 'Elena', 1).tail).toContain('SPEAKS_SOFTLY');
      expect(request({ ...s, dynamicCast: { reinject: false } }, 'Elena', 1).tail).not.toContain('SPEAKS_SOFTLY');
      const summarized = { ...s, chapters: [{ id: 'ch', title: 'Earlier', summary: 'They met.', fromTurn: 0, toTurn: 1, frozenAt: 5 }] };
      expect(request(summarized, 'Wait').text).not.toContain('SPEAKS_SOFTLY');
      expect(request(summarized, 'Elena').tail).toContain('SPEAKS_SOFTLY');
    }
    second.cast[1]!.context!.fields![0]!.text = 'SPEAKS_FAST';
    const revised = request(second, 'Elena');
    expect(revised.text).not.toContain('SPEAKS_SOFTLY');
    expect(revised.tail).toContain('SPEAKS_FAST');
    expect(request(undoLast(second)!, 'Elena').text).toContain('SPEAKS_FAST');
  });

  it('prepares only the next selected reply, without activating a character, triggering lore or writing an anchor', async () => {
    const s = create();
    s.codex = [{ ...createSampleStory().codex[0]!, keywords: ['Elena'], pinned: false, revealed: true, content: 'SECRET_LORE', readOnce: true }];
    const first = await play(s, 'Wait', 'An empty road.\n<notes>People: Do not introduce Ada.\nPrepare: Ada; Oren; Elena Vega</notes>');
    const preview = request(first, 'Still waiting.');
    expect(preview.tail).toContain('CAPTAIN_STYLE');
    expect(preview.text).not.toMatch(/ADA_STYLE|OREN_STYLE|SECRET_LORE/);
    expect(preview.castReport?.rows[1]?.placement).toBe('prepared');
    expect(preview.castRefs).toBeUndefined();
    expect(request({ ...first, dynamicCast: { prepare: false } }, 'Wait').tail).not.toContain('CAPTAIN_STYLE');
    expect(request(toggleStoryPack(first, 'notes', false), 'Wait').tail).not.toContain('CAPTAIN_STYLE');
    const second = await play(first, 'Leave instead', 'Outside the city.');
    expect(request(second, 'Wait').text).not.toContain('CAPTAIN_STYLE');
    expect(second.codex[0]!.consumed).not.toBe(true);
    const alt = await retryLast(first, settings, answer('A different path.\n<notes>People: Elena waits.</notes>'));
    if (!alt.ok) throw new Error('Synthetic retry failed');
    expect(request(alt.story, 'Wait').tail).not.toContain('CAPTAIN_STYLE');
    expect(request(selectSwipe(alt.story, 0, 0)!, 'Wait').tail).toContain('CAPTAIN_STYLE');
    expect(request(forkStoryAtTurn(second, 0)!, 'Wait').tail).toContain('CAPTAIN_STYLE');
  });

  it('honors disabled packs and the real history window without erasing saved references or waking dormant sheets', async () => {
    const s = create();
    s.dynamicCast = { keepTurns: 0 };
    s.codex = [{ ...createSampleStory().codex[0]!, keywords: ['gate'], pinned: false, revealed: true, content: 'GATE_LORE' }];
    s.sheets = { ...defaultStorySheets(true), list: [{
      id: 'sh_4', name: 'Oren', castId: s.cast[3]!.id, aliases: [], status: 'waiting', send: 'always',
      text: 'Vitals:\nHP: 30', origin: 'user', updatedAt: 1, aiUpdates: true,
    }] };
    const first = await play(s, 'Elena and Oren by the gate', 'A bell rings.');
    expect(first.sheets!.list[0]!.status).toBe('waiting');
    const second = await play(first, 'Wait', 'Still no answer.');
    const off = toggleStoryPack(second, 'codex', false);
    expect(request(off, 'Wait').text).not.toContain('GATE_LORE');
    expect(request(toggleStoryPack(off, 'codex', true), 'Wait').text).toContain('GATE_LORE');
    const short = request(second, 'Wait', 1);
    const estimate = estimateStoryPackImpacts(second, short).items.find((p) => p.id === 'dynamicCast')!;
    expect(estimate.promptTokens).toBe(short.castReport!.fixedTokens);
    expect(estimate.promptTokens).toBeLessThan(estimateStoryPackImpacts(second).items.find((p) => p.id === 'dynamicCast')!.promptTokens);
  });

  it('respects per-character timing, budgets, ambiguous names, explicit blocks and temporary delivery', async () => {
    const s = create();
    s.dynamicCast = { delivery: 'temporary', keepTurns: 1, budgetTokens: 1 };
    expect(request(s, 'Elena').castReport?.rows[1]?.reason).toBe('Over budget');
    s.dynamicCast.budgetTokens = 0;
    s.cast.push(newCharacter({ name: 'Elena Sol', personality: 'OTHER_ELENA' }));
    expect(request(s, 'Elena').text).not.toMatch(/CAPTAIN_STYLE|OTHER_ELENA/);
    const first = await play(s, 'Elena Vega', 'A nod.');
    expect(first.turns[0]!.castRefs).toBeUndefined();
    expect(request(first, 'Go').tail).toContain('CAPTAIN_STYLE');
    const second = await play(first, 'Go', 'A door opens.');
    expect(request(second, 'Go').tail).not.toContain('CAPTAIN_STYLE');
    second.cast[1]!.context!.mode = 'chapter';
    expect(request(second, 'Go').tail).toContain('CAPTAIN_STYLE');
    expect(request(editTurn(second, 0, { input: 'Wait' })!, 'Go').tail).not.toContain('CAPTAIN_STYLE');
  });

  it('never takes an article, a title or an ordinary word for a name, in profiles or in sheets', () => {
    const meet = (name: string, aliases: string[] = []) => {
      const s = create();
      s.cast = [s.cast[0]!, newCharacter({ name, personality: 'THEIR_STYLE', context: { aliases } })];
      s.sheets = { ...defaultStorySheets(true), list: [{
        id: 'sh_x', name, castId: s.cast[1]!.id, aliases: [], send: 'auto', aiUpdates: true, origin: 'user', status: 'waiting', updatedAt: 1,
        text: 'Vitals:\nHP: 22',
      }] };
      return s;
    };
    const found = (s: Story, input: string) => [request(s, input).tail.includes('THEIR_STYLE'),
      wakeWaitingSheets(s.sheets!.list, s.cast.map((c) => c.name), input).woken.length === 1];
    for (const [name, ordinary, called] of [
      ['The Stranger', 'I look at the sea.', 'I follow the Stranger.'],
      ['El Tuerto', 'Miro el mar.', 'Le hablo al Tuerto.'],
      ['Capitán Ibáñez', 'El capitán del barco duerme.', 'Busco a Ibáñez.'],
      ['Madame Roux', 'Une madame attend sur le quai.', 'Je salue Roux.'],
      ['Der alte Wirt', 'Der Regen fällt auf das alte Dach.', 'Ich frage den Wirt.'],
      ['Signora Bassi', 'Una signora aspetta.', 'Chiamo Bassi.'],
      ['Senhor Rocha', 'O senhor da loja sorri.', 'Falo com Rocha.'],
      ['Lady Ashe', 'I greet an old lady.', 'I bow to Ashe.'],
      ['Will Turner', 'I will go. Will you?', 'I ask Will about the map.'],
      ['Rose Marlow', 'She rose from the chair.', 'Rose, come here.'],
    ] as const) {
      const s = meet(name);
      expect(found(s, ordinary), name).toEqual([false, false]);
      expect(found(s, called), name).toEqual([true, true]);
      expect(found(s, `then ${name.toLowerCase()} speaks`), name).toEqual([true, true]);
    }
    expect(found(meet('Mara Quill'), 'i wave at mara')).toEqual([true, true]);
    expect(found(meet('The Stranger', ['the']), 'I look at the sea.')[0]).toBe(true);
  });

  it('keeps the live character context through opening choices without copying long fields into snapshots', () => {
    const s = create();
    s.openings = [
      { id: 'one', title: 'Quay', narration: 'Fog rolls in.', present: [s.cast[1]!.id] },
      { id: 'two', title: 'Hill', narration: 'Clouds pass.', present: [] },
    ];
    const started = openingTurn(s, 'one');
    if (typeof started === 'string') throw new Error(started);
    expect(started.story.cast[1]!.context).toEqual(s.cast[1]!.context);
    expect(JSON.stringify(started.turn)).not.toContain('SPEAKS_SOFTLY');
    expect(request(started.story, 'Wait').tail).toContain('CAPTAIN_STYLE');
    const other = selectSwipe(hydrateStory(started.story)!, 0, 1)!;
    expect(request(other, 'Wait').text).not.toMatch(/CAPTAIN_STYLE|AUTHOR_ONLY/);
    expect(request(other, 'the skipper').tail).toContain('SPEAKS_SOFTLY');
  });

  it('keeps Extend references only on their selected version and forgets them on edit or deletion', async () => {
    const first = await play(create(), 'Listen.', 'Elena walks in.');
    const alt = await retryLast(first, settings, answer('Nobody comes.'));
    if (!alt.ok) throw new Error('Synthetic retry failed');
    const extended = await continueLast(selectSwipe(alt.story, 0, 0)!, settings, answer('A clock ticks.'));
    if (!extended.ok) throw new Error('Synthetic Extend failed');
    expect(extended.turn.castRefs).toHaveLength(1);
    const restored = parseStory(extended.story)!;
    const other = selectSwipe(restored, 0, 1)!;
    expect(request(other, 'Wait').text).not.toContain('CAPTAIN_STYLE');
    const back = selectSwipe(other, 0, 0)!;
    expect(request(back, 'Elena').text.match(/CAPTAIN_STYLE/g)).toHaveLength(1);
    expect(request(back, 'Elena').tail).not.toContain('CAPTAIN_STYLE');
    expect(request(deleteMessage(back, 0, 'reply')!, 'Wait').text).not.toContain('CAPTAIN_STYLE');
    const edited = editTurn(back, 0, { input: 'Look up.', narration: 'It rains.' })!;
    expect(request(selectSwipe(edited, 0, 0)!, 'Wait').text).not.toContain('CAPTAIN_STYLE');
  });

  it('consumes a preparation on Extend and never promotes private-only text to lore, chapter or sheet evidence', async () => {
    const first = await play(create(), 'Listen.', 'A bell.\n<notes>Now: dusk\nPrepare: Elena Vega</notes>');
    const extended = await continueLast(first, settings, answer('No one answers.'));
    if (!extended.ok) throw new Error('Synthetic Extend failed');
    const next = request(extended.story, 'Look around.');
    expect(next.tail).toContain('Now: dusk');
    expect(next.text).not.toContain('CAPTAIN_STYLE');
    const only = await play(create(), 'Wait.', '<notes>Now: PRIVATE_PLAN\nPrepare: Elena Vega</notes>');
    expect(request(only, 'Wait.').text).not.toContain('CAPTAIN_STYLE');
    expect(summaryTurnsText(only)).not.toMatch(/PRIVATE_PLAN|Elena/);
    const more = await continueLast(only, settings, answer('A light appears.'));
    if (!more.ok) throw new Error('Synthetic Extend failed');
    expect(summaryTurnsText(more.story)).not.toMatch(/PRIVATE_PLAN|Elena/);
  });

  it('rewinds sheet values, not a later decision to hide a field, including pre-reply and swipe snapshots', async () => {
    const s = create();
    s.sheets = { ...defaultStorySheets(true), list: [{
      id: 'sh_1', name: 'Luz', castId: s.cast[0]!.id, isProtagonist: true, aliases: [], send: 'always', aiUpdates: true,
      origin: 'user', status: 'active', updatedAt: 1, text: 'Vitals:\nHP: 22\nSecret: PRIVATE_STAT',
    }] };
    const first = await play(s, 'Wait', 'A quiet road.');
    first.turns[0]!.preReplySheets = structuredClone(s.sheets.list);
    const sheet = first.sheets!.list[0]!;
    sheet.text = sheet.text.replace('22', '19');
    sheet.context = { rules: [{ section: 'Vitals', field: 'Secret', mode: 'never' }] };
    const retry = await retryLast(first, settings, answer('The wind picks up.'));
    if (!retry.ok) throw new Error('Synthetic retry failed');
    expect(JSON.stringify(retry.lastBody)).not.toContain('PRIVATE_STAT');
    for (const story of [undoLast(first)!, selectSwipe(retry.story, 0, 0)!, deleteMessage(first, 0, 'reply')!]) {
      const { tail } = request(story, 'Wait');
      expect(tail).toContain('HP: 22');
      expect(tail).not.toContain('PRIVATE_STAT');
      expect(story.sheets!.list[0]!.text).toContain('PRIVATE_STAT');
    }
  });

  it('projects only current sheet lines, keeps hidden values out of secondary requests and preserves stored data', () => {
    const s = create();
    s.turns = [authoredOpening('Elena Vega enters with a map.')];
    s.sheets = { ...defaultStorySheets(true), list: [{
      id: 'sh_1', name: 'Luz', castId: s.cast[0]!.id, isProtagonist: true, aliases: [], send: 'always', aiUpdates: true,
      origin: 'user', status: 'active', updatedAt: 1, text: 'Vitals:\nHP: 22\nSecret: PRIVATE_STAT\n\nInventory:\n- Compass',
      context: { rules: [
        { section: 'Vitals', field: 'Secret', mode: 'never' },
        { section: 'Inventory', mode: 'keyword', keywords: ['bag'] },
      ] },
    }] };
    const before = request(s, 'Wait');
    expect(before.tail).toContain('HP: 22');
    expect(before.text).not.toMatch(/PRIVATE_STAT|Compass/);
    s.sheets.list[0]!.text = s.sheets.list[0]!.text.replace('22', '19');
    const after = request(hydrateStory(s)!, 'Check my bag');
    expect(after.tail).toContain('Compass');
    expect(after.tail).toContain('HP: 19');
    expect(after.system).toBe(before.system);
    const ai = buildSheetUpdateRequest(s, 0, 1, settings.baseUrl, true, settings.model);
    const coach = buildImpersonateRequest(s, settings);
    for (const result of [ai, coach]) {
      if (!result.ok) throw new Error('Expected a secondary request');
      expect(JSON.stringify(result.body)).not.toMatch(/PRIVATE_STAT|AUTHOR_ONLY/);
    }
    expect(s.sheets.list[0]!.text).toContain('PRIVATE_STAT');
  });

  it('uses visible aliases for linked sheets and auxiliary models but never wakes a sheet for a preparation', async () => {
    const s = create();
    s.sheets = { ...defaultStorySheets(true), list: [{
      id: 'sh_elena', name: 'Elena Vega', castId: s.cast[1]!.id, aliases: ['EV'], send: 'auto', aiUpdates: true,
      origin: 'user', status: 'waiting', updatedAt: 1, text: 'Vitals:\nHP: 22\nSecret:DO_NOT_SEND\nInventory:\n- Rope',
      context: { rules: [
        { section: 'Vitals:', mode: 'never' },
        { section: 'Vitals', field: 'HP', mode: 'always' },
        { section: 'Inventory', mode: 'keyword', keywords: ['boat'], negativeKeywords: ['toy'] },
      ] },
    }] };
    const first = await play(s, 'Wait', 'No one in sight.\n<notes>Prepare: Elena Vega</notes>');
    expect(first.sheets!.list[0]!.status).toBe('waiting');
    expect(request(first, 'Wait').tail).not.toContain('HP: 22');
    expect(request(first, 'EV at the boat').tail).toContain('Rope');
    const second = await play(first, 'Ask the skipper about the toy boat.', 'The tide turns.');
    expect(second.sheets!.list[0]!.status).toBe('active');
    const ai = buildSheetUpdateRequest(second, 1, 2, settings.baseUrl, true, settings.model);
    const coach = buildImpersonateRequest(second, settings);
    if (!ai.ok || !coach.ok) throw new Error('Missing secondary request');
    expect(JSON.stringify(ai.body)).toContain('HP: 22');
    expect(JSON.stringify(coach.body)).toContain('CAPTAIN_STYLE');
    expect(JSON.stringify([ai.body, coach.body, request(second, 'Wait').body])).not.toMatch(/DO_NOT_SEND|AUTHOR_ONLY|Rope/);
    second.cast[1]!.context!.mode = 'dormant';
    const hidden = buildSheetUpdateRequest(second, 1, 2, settings.baseUrl, true, settings.model);
    if (!hidden.ok) throw new Error(hidden.reason);
    expect(JSON.stringify([hidden.body, request(second, 'Elena').body])).not.toMatch(/HP: 22|CAPTAIN_STYLE|SPEAKS_SOFTLY/);
  });

  it('does not let dormant or private fields reach the coach when the protagonist changes delivery', () => {
    const s = create();
    s.turns = [authoredOpening('A storm outside.')];
    s.cast[0]!.context = { rules: { personality: { mode: 'never' } } };
    s.sheets = { ...defaultStorySheets(true), list: [{
      id: 'sh_player', name: 'Luz', castId: s.cast[0]!.id, isProtagonist: true, aliases: [], send: 'never', aiUpdates: false,
      origin: 'user', status: 'active', updatedAt: 1, text: 'Vitals:\nSecret: PLAYER_ONLY',
    }] };
    for (const story of [s, toggleStoryPack(s, 'dynamicCast', false)]) {
      const coach = buildImpersonateRequest(story, settings);
      if (!coach.ok) throw new Error(coach.reason);
      expect(JSON.stringify([coach.body, request(story, 'Wait').body])).not.toMatch(/PLAYER_ONLY|HERO_STYLE|AUTHOR_ONLY|OREN_STYLE/);
    }
  });

  it('ignores narrator-only messages, Continue prompts and Sheet AI headings when matching visible cues', () => {
    const s = create();
    s.turns = [{ ...authoredOpening('<notes>Elena is not here. Prepare: Elena Vega</notes>'), kind: 'continue', input: 'Ask the skipper' }];
    s.sheets = { ...defaultStorySheets(true), list: [{
      id: 'sh_elena', name: 'Elena Vega', castId: s.cast[1]!.id, aliases: [], status: 'active', send: 'auto',
      text: 'Vitals:\nHP: 22', origin: 'user', updatedAt: 1, aiUpdates: true,
      context: { keywords: ['Player', 'Turn', 'Narration'] },
    }] };
    expect(sceneRoster(s)).toEqual([]);
    expect(request(s, 'Wait').text).not.toMatch(/CAPTAIN_STYLE|HP: 22/);
    const ai = buildSheetUpdateRequest(s, 0, 1, settings.baseUrl, true, settings.model);
    if (!ai.ok) throw new Error(ai.reason);
    expect(JSON.stringify(ai.body)).not.toMatch(/CAPTAIN_STYLE|HP: 22/);
    s.turns[0]!.narration = 'The skipper waves.';
    expect(sceneRoster(s).map((sh) => sh.name)).toEqual(['Elena Vega']);
  });

  it('keeps the app contract distinct from editable storyteller prose, with no invented tools', () => {
    const s = create();
    s.prompts.system = 'ORIGINAL_SYSTEM';
    s.prompts.narrator = 'ORIGINAL_VOICE';
    s.packs!.functions = true;
    s.localRules = [{ name: 'Signal', text: 'RULE_TEXT', keywords: ['lantern'], negativeKeywords: ['covered'] }];
    const built = request(s, 'Light the lantern');
    expect(built.system).toContain('ORIGINAL_SYSTEM');
    expect(built.system).toContain('ORIGINAL_VOICE');
    expect(built.system).toContain('## Narrator guide');
    expect(built.system).toContain('Protagonist control:');
    expect(built.tail).toContain('RULE_TEXT');
    expect(built.body.tools).toBeUndefined();
    expect(request(s, 'A covered lantern').text).not.toContain('RULE_TEXT');
    const off = request({ ...s, narratorGuide: false }, 'Light the lantern');
    expect(off.system).not.toMatch(/## Narrator guide|Prepare:|SillyNexus handles context/);
    expect(off.system).toContain('ORIGINAL_VOICE');
    expect(off.system).toContain('Protagonist control:');
    expect(off.tail).toContain('RULE_TEXT');
  });
});
