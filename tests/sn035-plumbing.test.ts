import { describe, expect, it } from 'vitest';
import { hydrateStory, parseStory } from '../src/core/storage.ts';
import { MAX_SWIPES, evictSwipes, retryLast, selectSwipe } from '../src/core/actions.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { NANOGPT_BASE_URL } from '../src/core/endpoint.ts';
import { takeSnapshot } from '../src/core/factory.ts';
import type { GenerateOk, Swipe } from '../src/core/types.ts';

const SETTINGS = { ...DEFAULT_SETTINGS, model: 'm', baseUrl: NANOGPT_BASE_URL, provider: undefined, reasoning: undefined };

const swipe = (narration: string, extra: Partial<Swipe> = {}): Swipe => ({
  narration, reasoning: null, toolEvents: [], exchange: [], rounds: [], usage: null, model: null,
  createdAt: 1, guidance: '', after: null, media: undefined, ...extra,
});

/** Synthetic raw story: two cast members, two authored openings and an opening turn offering both. */
function raw() {
  const scene = (time: string) => ({ time, scenery: 'hall' });
  return {
    id: 'story-op-1', title: 'Openings', premise: 'p', createdAt: 1, updatedAt: 2,
    scene: scene('dusk'),
    cast: [
      { id: 'c_hero', name: 'Hero', present: true, isPlayer: true },
      { id: 'c_guide', name: 'Guide', present: false },
    ],
    openings: [
      { id: 'op_gate', title: 'At the gate', narration: 'You wait at the gate.', present: ['c_hero', 'c_guide', 'c_ghost', 'c_guide'] },
      { id: 'op_cell', title: '', narration: 'You wake in a cell.', scene: scene('night') },
      { id: 'op_blank', title: 'Blank', narration: '   ' },
    ],
    turns: [{
      id: 't_open', kind: 'opening', input: '', narration: 'You wake in a cell.', source: 'author', createdAt: 1,
      snapshot: { cast: [], codex: [], scene: scene('dusk') },
      swipeIndex: 1,
      swipes: [
        swipe('You wait at the gate.', { source: 'author', openingId: 'op_gate' } as Partial<Swipe>),
        swipe('You wake in a cell.', { source: 'author', openingId: 'op_cell' } as Partial<Swipe>),
        swipe('Generated.', { openingId: 'op_gate' } as Partial<Swipe>),
      ],
    }],
  };
}

describe('SN-035 storage plumbing', () => {
  it('reload keeps opening ids, authored swipes and cast references', () => {
    const s = hydrateStory(raw())!;
    expect(s.openings!.map((o) => [o.id, o.title])).toEqual([['op_gate', 'At the gate'], ['op_cell', 'Opening 2']]);
    expect(s.openings![0]!.present).toEqual(['c_hero', 'c_guide']);
    expect(s.openings![1]!.present).toBeUndefined();
    expect(s.openings![1]!.scene?.time).toBe('night');
    const sw = s.turns[0]!.swipes!;
    expect(sw.map((x) => [x.source, x.openingId])).toEqual([['author', 'op_gate'], ['author', 'op_cell'], [undefined, undefined]]);
    expect(hydrateStory(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });

  it('a fresh import mints new ids and remaps every reference to them', () => {
    const s = parseStory(raw())!;
    const [gate, cell] = s.openings!;
    expect(gate!.id).not.toBe('op_gate');
    expect(gate!.id).toMatch(/^op/);
    const hero = s.cast.find((c) => c.name === 'Hero')!.id;
    const guide = s.cast.find((c) => c.name === 'Guide')!.id;
    expect(hero).not.toBe('c_hero');
    expect(gate!.present).toEqual([hero, guide]);
    expect(s.turns[0]!.swipes!.map((x) => x.openingId)).toEqual([gate!.id, cell!.id, undefined]);
  });

  it('a story without openings stays without them', () => {
    const r = { ...raw(), openings: [{ title: 'x', narration: '' }] };
    expect(hydrateStory(r)!.openings).toBeUndefined();
    expect('openings' in parseStory({ ...raw(), openings: undefined })!).toBe(false);
  });
});

describe('SN-035 alternatives', () => {
  it('eviction keeps every authored alternative and the newest generated ones', () => {
    const authored = [0, 1, 2].map((i) => swipe(`A${i}`, { source: 'author' }));
    const generated = Array.from({ length: MAX_SWIPES + 3 }, (_, i) => swipe(`G${i}`));
    const list = [authored[0]!, ...generated.slice(0, 2), authored[1]!, ...generated.slice(2), authored[2]!];
    evictSwipes(list);
    expect(list.filter((x) => x.source === 'author')).toHaveLength(3);
    const kept = list.filter((x) => x.source !== 'author').map((x) => x.narration);
    expect(kept).toHaveLength(MAX_SWIPES);
    expect(kept[0]).toBe('G3');
    expect(kept[kept.length - 1]).toBe(`G${MAX_SWIPES + 2}`);
  });

  it('retry adds a generated alternative; selecting an authored one makes the turn authored again', async () => {
    const s = hydrateStory(raw())!;
    s.turns[0]!.snapshot = takeSnapshot(s);
    const reply: GenerateOk = {
      ok: true, content: 'A generated opening.', reasoning: null, usage: null, providerExtras: {},
      model: 'm', requestId: null, finishReason: 'stop', request: { url: 'https://mock.invalid', body: '' },
    };
    const r = await retryLast(s, SETTINGS, async () => reply);
    if (!r.ok) throw new Error(r.aborted ? 'aborted' : r.message);
    const t = r.story.turns[0]!;
    expect(t.swipes).toHaveLength(4);
    expect(t.swipeIndex).toBe(3);
    expect(t.source).toBe('api');
    expect(t.swipes![3]!.source).toBeUndefined();
    const back = selectSwipe(r.story, 0, 0)!;
    expect(back.turns[0]!.source).toBe('author');
    expect(back.turns[0]!.narration).toBe('You wait at the gate.');
  });

  it('retrying a legacy single authored opening keeps the original marked as authored', async () => {
    const s = hydrateStory({ ...raw(), openings: undefined, turns: [{ ...raw().turns[0], swipes: undefined, swipeIndex: undefined }] })!;
    s.turns[0]!.snapshot = takeSnapshot(s);
    const reply: GenerateOk = {
      ok: true, content: 'Generated.', reasoning: null, usage: null, providerExtras: {},
      model: 'm', requestId: null, finishReason: 'stop', request: { url: 'https://mock.invalid', body: '' },
    };
    const r = await retryLast(s, SETTINGS, async () => reply);
    if (!r.ok) throw new Error(r.aborted ? 'aborted' : r.message);
    const sw = r.story.turns[0]!.swipes!;
    expect(sw.map((x) => [x.source, x.openingId])).toEqual([['author', undefined], [undefined, undefined]]);
  });
});
