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
import { defaultStorySheets, sceneRoster } from '../src/core/sheets.ts';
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
