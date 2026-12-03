import { describe, expect, it } from 'vitest';
import { createLabController, type LabRemote } from '../src/core/labController.ts';
import { hydrateStory } from '../src/core/storage.ts';

function seed() {
  const base = hydrateStory({ id: 'story-keep-1', title: 'Keep ids', premise: 'p', turns: [], cast: [], createdAt: 1, updatedAt: 2 });
  if (!base) throw new Error('seed story must hydrate');
  const raw = {
    ...base,
    turns: [
      { id: 'turn-keep-a', kind: 'opening', input: '', narration: 'One.' },
      { id: 'turn-keep-b', kind: 'action', input: 'Go', narration: 'Two.' },
    ],
    cast: [{ id: 'cast-keep-a', name: 'Mara' }],
  };
  const stored = hydrateStory(raw);
  if (!stored) throw new Error('seed story must hydrate');
  return stored;
}

describe('SN-019 lab controller ids', () => {
  it('keeps story, turn and cast ids across open and reloadOpen', async () => {
    const stored = seed();
    const remote: LabRemote = {
      getStory: async () => ({ ok: true, story: JSON.parse(JSON.stringify(stored)), updatedAt: 5, media: [] }),
      putStory: async () => ({ ok: true, updatedAt: 6 }),
      putMedia: async () => ({ ok: true }),
      mediaUrl: () => '',
      log: async () => true,
    };
    const ctl = createLabController(remote, { saveDelayMs: 10_000, logDelayMs: 10_000 });
    const ids = (s: typeof stored) => ({ id: s.id, turns: s.turns.map((t) => t.id), cast: s.cast.map((c) => c.id) });
    expect(stored.turns.length).toBe(2);
    expect(stored.cast.length).toBe(1);

    expect((await ctl.open('story-keep-1')).ok).toBe(true);
    expect(ids(ctl.getSnapshot().open!.story)).toEqual(ids(stored));
    expect((await ctl.reloadOpen()).ok).toBe(true);
    expect(ids(ctl.getSnapshot().open!.story)).toEqual(ids(stored));
    expect(ctl.getSnapshot().open!.id).toBe(ctl.getSnapshot().open!.story.id);
    await ctl.close();
  });

  it('reports a clear error when the stored story cannot be read', async () => {
    const remote: LabRemote = {
      getStory: async () => ({ ok: true, story: 'garbage', updatedAt: 1, media: [] }),
      putStory: async () => ({ ok: true, updatedAt: 2 }),
      putMedia: async () => ({ ok: true }),
      mediaUrl: () => '',
      log: async () => true,
    };
    const ctl = createLabController(remote);
    const r = await ctl.open('x');
    expect(r.ok).toBe(false);
    expect(ctl.getSnapshot().open).toBeNull();
  });
});
