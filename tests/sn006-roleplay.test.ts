import { describe, expect, it } from 'vitest';
import type { ChatBody, GenerateResponse, Story } from '../src/core/types.ts';
import { DEFAULT_PROMPTS, DEFAULT_SETTINGS, LEGACY_NARRATOR, defaultPlay } from '../src/core/defaults.ts';
import { buildRequest, buildSystem } from '../src/core/prompts.ts';
import { applyMediaSelection, buildMediaRequest, mediaOptions } from '../src/core/mediaPicker.ts';
import { loadSettings, parseStory } from '../src/core/storage.ts';
import { runTurn, undoLast } from '../src/core/runTurn.ts';
import type { Transport } from '../src/core/runTurn.ts';
import { continueLast, retryLast, selectSwipe } from '../src/core/actions.ts';
import { createSampleStory } from './fixtures.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'narrator', provider: undefined, reasoning: undefined };
const usage = { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 70 }, cost: 0.001 };
const reply = (content: string, model = 'narrator'): GenerateResponse => ({
  ok: true, content, model, usage, providerExtras: {}, requestId: null,
  finishReason: 'stop', request: { url: 'https://mock.invalid/chat/completions', body: '' },
});
const selection = (foreground = 'f0', background = 'simple:woods', name = '') =>
  JSON.stringify({ foreground, background, name });
function plain(media = false): Story {
  const s = createSampleStory();
  s.foregrounds = [
    { label: 'Mara Quill - wary', media: 'a'.repeat(64), character: 'Mara Quill' },
    { label: 'Lantern keeper', media: 'b'.repeat(64) },
  ];
  s.play = defaultPlay(media);
  s.play.media.model = 'visual-model';
  return s;
}
function transport(answers: GenerateResponse[], bodies: ChatBody[]): Transport {
  let i = 0;
  return async (body) => {
    bodies.push(body);
    const r = answers[i++];
    if (!r) throw new Error('Unexpected request');
    return r;
  };
}

describe('ordinary roleplay', () => {
  it('sends no tools, tool results, retired scene calls or game state', () => {
    const s = plain();
    s.turns[0]!.exchange = [
      { role: 'assistant', content: null, tool_calls: [{ id: 'old', type: 'function', function: { name: 'set_scene', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'old', content: '{"location":"stale place"}' },
    ];
    const r = buildRequest(s, settings, 'I open the window and ask about the rain.');
    if (!r.ok) throw new Error(r.reason);
    expect('tools' in r.body).toBe(false);
    expect('tool_choice' in r.body).toBe(false);
    expect(r.body.messages.some((m) => (m.role as string) === 'tool' || 'tool_calls' in m)).toBe(false);
    expect(JSON.stringify(r.body)).not.toContain('stale place');
    expect(JSON.stringify(r.body)).not.toContain('Active quests:');
    expect(JSON.stringify(r.body)).not.toContain('HP 10');
    expect(r.body.messages[0]!.content).toContain('OBJECTIVE AND PERSONA');
    expect(r.body.messages.at(-1)!.content).toContain('3–5 short prose paragraphs for this passage; stop by paragraph 5');
  });

  it('applies story model and editable perspective/control/reminder without replaying the reminder', () => {
    const s = plain();
    s.play!.model = 'my-story-model';
    s.play!.perspective = 'first';
    s.play!.protagonistControl = 'free';
    s.prompts.reminder = 'ONE-TURN-REMINDER';
    const r = buildRequest(s, settings, 'Go');
    if (!r.ok) throw new Error(r.reason);
    expect(r.body.model).toBe('my-story-model');
    expect(r.body.messages[0]!.content).toContain('first person');
    expect(r.body.messages[0]!.content).toContain('You also play the protagonist (control includes the protagonist) as an active character');
    expect(r.body.messages.filter((m) => m.content?.includes('ONE-TURN-REMINDER'))).toHaveLength(1);
    const before = buildSystem(s);
    s.scene.background = 'A different picture';
    s.scene.foreground = 'Mara Quill';
    expect(buildSystem(s)).toBe(before);
  });

  it('does not present visual location, time, foreground or presence as authoritative RPG state', () => {
    const s = createSampleStory();
    (s.scene as unknown as Record<string, string>).location = 'STALE-VISUAL-LOCATION';
    s.scene.background = 'PRESENTATION-ONLY-BACKDROP';
    s.scene.foreground = 'PRESENTATION-ONLY-MOOD';
    const r = buildRequest(s, settings, 'We leave for another town.');
    if (!r.ok) throw new Error(r.reason);
    const text = JSON.stringify(r.body);
    expect(text).not.toContain('STALE-VISUAL-LOCATION');
    expect(text).not.toContain('PRESENTATION-ONLY-BACKDROP');
    expect(text).not.toContain('PRESENTATION-ONLY-MOOD');
    expect(text).not.toContain('Elsewhere:');
  });
});

describe('migration and persistence', () => {
  it('only replaces exact legacy prompt defaults', () => {
    const old = plain();
    delete old.play;
    old.prompts.narrator = LEGACY_NARRATOR;
    const migrated = parseStory(old)!;
    expect(migrated.play!.media.enabled).toBe(true);
    expect(migrated.prompts.narrator).toBe(DEFAULT_PROMPTS.narrator);
    old.prompts.narrator = 'A custom narrator that must survive';
    expect(parseStory(old)!.prompts.narrator).toBe(old.prompts.narrator);
  });

  it('keeps label-only backgrounds, single foreground and model/prompt choices', () => {
    const s = plain(true);
    s.backgrounds = [{ label: 'Workshop', media: '' }];
    s.scene.foreground = 'Lantern keeper';
    s.play!.media.prompt = 'Custom {{foregroundOptions}}';
    s.play!.model = 'chosen';
    const restored = parseStory(s)!;
    expect(restored.backgrounds).toEqual(s.backgrounds);
    expect(restored.scene.foreground).toBe('Lantern keeper');
    expect(restored.play).toEqual(s.play);
  });

  it('bounds local reading preferences and does not persist API keys through settings parsing', () => {
    const store = { getItem: () => JSON.stringify({ presentation: { fontSize: 200, wordsPerMinute: -5 }, apiKey: 'secret' }), setItem() {}, removeItem() {} };
    const s = loadSettings(store);
    expect(s.presentation!.fontSize).toBe(28);
    expect(s.presentation!.wordsPerMinute).toBe(100);
    expect(s).not.toHaveProperty('apiKey');
  });
});

describe('separate visual selection', () => {
  it('sends only the latest complete prose and labelled options to its own model, with no functions/images/history', () => {
    const s = plain(true);
    const r = buildMediaRequest(s, 'LATEST COMPLETE PROSE', 'narrator', true)!;
    expect(r.model).toBe('visual-model');
    expect('tools' in r).toBe(false);
    expect(r.messages).toHaveLength(2);
    expect(r.messages[1]!.content).toContain('LATEST COMPLETE PROSE');
    expect(JSON.stringify(r)).not.toContain(s.turns[0]!.narration);
    expect(JSON.stringify(r)).not.toContain('data:image');
    expect(r.messages[0]!.content).toContain('Lantern keeper');
    expect(mediaOptions(s).foregrounds.map((f) => f.key)).toEqual(['f0', 'f1']);
  });

  it('validates all options atomically and supports a single simple placeholder', () => {
    const s = plain(true);
    const before = structuredClone(s.scene);
    expect(applyMediaSelection(s, selection('f0', 'invented')).status).toBe('error');
    expect(s.scene).toEqual(before);
    expect(applyMediaSelection(s, selection('f9', 'simple:woods')).status).toBe('error');
    expect(s.scene).toEqual(before);
    expect(applyMediaSelection(s, selection()).status).toBe('selected');
    expect(s.scene.foreground).toBe('Mara Quill - wary');
    expect(s.scene.scenery).toBe('woods');
    expect(applyMediaSelection(s, JSON.stringify({ foreground: 'unlisted', name: 'A courier', background: 'simple:hall' })).status).toBe('selected');
    expect(s.scene.foreground).toBe('@figure');
    expect(s.scene.foregroundLabel).toBe('A courier');
    expect(applyMediaSelection(s, selection('none')).status).toBe('selected');
    expect(s.scene.foreground).toBe('');
  });

  it('attributes both calls but keeps narration context and prefix separate, and undo restores visuals', async () => {
    const s = plain(true);
    const bodies: ChatBody[] = [];
    const phases: string[] = [];
    const r = await runTurn(s, settings, 'I enter the woods.', transport([reply('You enter the woods.'), reply(selection(), 'visual-model')], bodies), { onRequest: (_body, _round, purpose) => phases.push(purpose) });
    if (!r.ok) throw new Error('turn failed');
    expect(bodies).toHaveLength(2);
    expect(phases).toEqual(['narration', 'media']);
    expect(bodies.every((b) => !('tools' in b))).toBe(true);
    expect(r.turn.toolEvents).toEqual([]);
    expect(r.turn.rounds.map((x) => x.purpose)).toEqual(['narration', 'media']);
    expect(r.turn.stats!.cost).toBe(0.002);
    expect(r.turn.stats!.promptTokens).toBe(200);
    expect(r.turn.stats!.contextTokens).toBe(100);
    expect(r.lastBody.model).toBe('narrator');
    expect(r.requests[1]!.purpose).toBe('media');
    expect(r.story.scene.scenery).toBe('woods');
    expect(undoLast(r.story)!.scene).toEqual(s.scene);
    const next = buildRequest(r.story, settings, 'I wait.');
    if (!next.ok) throw new Error(next.reason);
    expect(JSON.stringify(next.body)).not.toContain('"character":"c0"');
  });

  it('preserves completed narration on invalid JSON, provider error and a stopped picker', async () => {
    for (const fail of [reply('invalid'), { ok: false as const, error: { code: 'unavailable', message: 'Picker unavailable' } }]) {
      const s = plain(true);
      const r = await runTurn(s, settings, 'Go', transport([reply('You go.'), fail], []));
      if (!r.ok) throw new Error('narration was lost');
      expect(r.turn.narration).toBe('You go.');
      expect(r.turn.media!.status).toBe('error');
      expect(r.story.scene).toEqual(s.scene);
      if (!fail.ok) expect(r.turn.stats!.cost).toBeNull();
    }
    let i = 0;
    const r = await runTurn(plain(true), settings, 'Go', async () => ++i === 1 ? reply('You go.') : { aborted: true });
    expect(r.ok && r.turn.narration).toBe('You go.');
    i = 0;
    const thrown = await runTurn(plain(true), settings, 'Go', async () => {
      if (++i === 1) return reply('You go.');
      throw new Error('Simulated network disconnection');
    });
    expect(thrown.ok && thrown.turn.narration).toBe('You go.');
    expect(thrown.ok && thrown.turn.media?.status).toBe('error');
  });

  it('keeps visual selections with retries/swipes and selects against the whole continued reply', async () => {
    const first = await runTurn(plain(true), settings, 'Go', transport([reply('FIRST PART'), reply(selection())], []));
    if (!first.ok) throw new Error('first turn failed');
    const second = await retryLast(first.story, settings, transport([reply('RETRY PART'), reply(selection('none', 'simple:hall'))], []));
    if (!second.ok) throw new Error('retry failed');
    expect(second.story.scene.scenery).toBe('hall');
    expect(selectSwipe(second.story, second.story.turns.length - 1, 0)!.scene.scenery).toBe('woods');
    const bodies: ChatBody[] = [];
    const continued = await continueLast(second.story, settings, transport([reply('ENDING'), reply(selection('none', 'simple:hall'))], bodies));
    expect(continued.ok).toBe(true);
    expect(bodies[1]!.messages[1]!.content).toContain('RETRY PART\n\nENDING');
  });
});
