import { describe, expect, it } from 'vitest';
import type { GenerateOk, Story } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { runTurn } from '../src/core/runTurn.ts';
import type { Transport } from '../src/core/runTurn.ts';
import { continueLast } from '../src/core/actions.ts';
import { hydrateStory, parseSave, serializeSave } from '../src/core/storage.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'm1', provider: undefined, reasoning: undefined };
const reply = (content: string, reasoning: string | null = null): GenerateOk => ({
  ok: true, content, reasoning, usage: null, providerExtras: {}, requestId: null, model: 'm1',
  finishReason: 'stop', request: { url: 'mock://', body: '' },
});
const scripted = (answers: GenerateOk[]): Transport => {
  let i = 0;
  return async () => {
    const a = answers[i++];
    if (!a) throw new Error('unexpected request');
    return a;
  };
};
const pad = (n: number, tail: string) => 'x'.repeat(n - tail.length) + tail;
const reopen = (s: Story): Story => {
  const h = hydrateStory(JSON.parse(JSON.stringify(s)));
  if (!h) throw new Error('hydrate failed');
  return h;
};

describe('AUD-A2: free story text is reopened losslessly', () => {
  it('keeps unique suffixes beyond every former text limit', () => {
    const s = createSampleStory();
    s.prompts.narrator = pad(20001, 'PROMPT-END');
    s.premise = pad(30001, 'PREMISE-END');
    s.codex[0]!.content = pad(40001, 'CODEX-END');
    s.turns = [{
      ...(s.turns[0] ?? {}), id: 't-a', kind: 'action', input: pad(20001, 'INPUT-END'), narration: pad(100001, 'NARR-END'),
      reasoning: pad(100001, 'REASON-END'), createdAt: 1, source: 'api', model: 'm1', usage: null, toolEvents: [], exchange: [],
      snapshot: null, rounds: [], prefixHash: null, firstDiff: null, stats: null, media: undefined,
    } as never];
    const h = reopen(s);
    expect(h.prompts.narrator).toBe(s.prompts.narrator);
    expect(h.premise).toBe(s.premise);
    expect(h.codex[0]!.content).toBe(s.codex[0]!.content);
    expect(h.turns[0]!.input).toBe(s.turns[0]!.input);
    expect(h.turns[0]!.narration).toBe(s.turns[0]!.narration);
    expect(h.turns[0]!.reasoning).toBe(s.turns[0]!.reasoning);
  });

  it('keeps a Continue-extended reply (>100000 chars) through persistence and hydration', async () => {
    const first = await runTurn(createSampleStory(), settings, 'go', scripted([reply('Opening. ' + 'a'.repeat(60000))]));
    if (!first.ok) throw new Error('turn failed');
    const tail = pad(60000, 'CONTINUED-END');
    const r = await continueLast(first.story, settings, scripted([reply(tail, pad(100500, 'THINK-END'))]));
    if (!r.ok) throw new Error('continue failed');
    const full = r.turn.narration;
    expect(full.length).toBeGreaterThan(100000);
    expect(full.endsWith('CONTINUED-END')).toBe(true);
    expect(reopen(r.story).turns.at(-1)!.narration).toBe(full);
    expect(reopen(r.story).turns.at(-1)!.reasoning).toBe(r.turn.reasoning);
    const saved = parseSave(serializeSave([r.story]));
    if (!saved.ok) throw new Error(saved.reason);
    expect(saved.stories[0]!.turns.at(-1)!.narration.endsWith('CONTINUED-END')).toBe(true);
  });

  it('keeps text and images whose name was cleared, and drops what is empty', () => {
    const s = createSampleStory(false);
    const entry = s.codex[0]!, img = (n: number) => String(n).repeat(32);
    s.codex = [{ ...entry, title: ' ', slug: 'bell-law', content: 'Nobody rings the bell twice.' }, { ...entry, id: 'x_blank', title: '', slug: '', description: '', content: ' ' }];
    s.codexSuggestions = [{ id: 'sug_1', chapterId: '', chapterLabel: '', category: 'lore', title: '', keywords: [], content: 'The lamp is out.', createdAt: 1 }];
    s.backgrounds = [{ label: 'Background', media: img(1) }, { label: ' ', media: img(2) }];
    s.foregrounds = [{ label: '', media: img(3) }];
    const h = reopen(s);
    expect(h.codex.map((e) => [e.title, e.slug, e.content])).toEqual([['Untitled', 'bell-law', 'Nobody rings the bell twice.']]);
    expect(h.codexSuggestions?.map((x) => [x.title, x.content])).toEqual([['Untitled', 'The lamp is out.']]);
    expect(h.backgrounds).toEqual([{ label: 'Background', media: img(1) }, { label: 'Background 2', media: img(2) }]);
    expect(h.foregrounds).toEqual([{ label: 'Foreground', media: img(3) }]);
  });

  it('keeps a Codex of any size whole', () => {
    const s = createSampleStory(false);
    const words = Array.from({ length: 50 }, (_, i) => pad(90, ` word ${i}`));
    const entry = { ...s.codex[0]!, pinned: false, title: pad(400, 'TITLE-END'), description: pad(400, 'NOTE-END'), callWhen: pad(400, 'CUE-END'), lockedHint: pad(400, 'HINT-END'), keywords: words, negativeKeywords: words };
    s.codex = [entry, ...Array.from({ length: 700 }, (_, i) => ({ ...s.codex[1]!, id: `x_${i}`, slug: `entry-${i}`, title: `Entry ${i}` }))];
    const suggestion = { chapterId: '', chapterLabel: '', category: 'lore' as const, title: 'A door', keywords: words, content: pad(5000, 'IDEA-END'), createdAt: 1 };
    s.codexSuggestions = Array.from({ length: 150 }, (_, i) => ({ ...suggestion, id: `sug_${i}` }));
    const h = reopen(s);
    expect(h.codex).toHaveLength(701);
    expect(h.codex[0]).toMatchObject({ title: entry.title, description: entry.description, callWhen: entry.callWhen, lockedHint: entry.lockedHint, keywords: words, negativeKeywords: words });
    expect(h.codexSuggestions).toHaveLength(150);
    expect(h.codexSuggestions![0]).toMatchObject({ content: suggestion.content, keywords: words });
  });

  it('still hydrates more than 2000 turns', () => {
    const s = createSampleStory();
    const base = { ...(s.turns[0] ?? {}), kind: 'action', input: 'i', narration: 'n', createdAt: 1, source: 'api', model: 'm1', usage: null, toolEvents: [], exchange: [], snapshot: null, rounds: [], prefixHash: null, firstDiff: null, stats: null } as never as Story['turns'][number];
    s.turns = Array.from({ length: 2001 }, (_, i) => ({ ...base, id: `t-${i}`, narration: `n${i}` }));
    const h = reopen(s);
    expect(h.turns.length).toBe(2001);
    expect(h.turns[2000]!.narration).toBe('n2000');
  });

  it('keeps bounded metadata bounded', () => {
    const s = createSampleStory();
    s.codex[0]!.slug = 'a'.repeat(500);
    const h = hydrateStory(JSON.parse(JSON.stringify(s)));
    expect(h).not.toBeNull();
    expect(h!.codex[0]!.slug.length).toBeLessThan(500);
  });
});
