import { describe, expect, it } from 'vitest';
import { authoredOpening } from '../src/core/factory.ts';
import { lastReplyAt, playedAt, recentlyPlayed, serverStories, sortLibrary, storyStats } from '../src/core/libraryIndex.ts';
import type { LibraryStory } from '../src/core/libraryIndex.ts';
import { createLocalStoryController, createMemoryLocalStoryBackend } from '../src/core/localStories.ts';
import { addOpenPlaythrough, freshStart } from '../src/core/playthroughs.ts';
import { addLedgers, applySpend, emptyLedger } from '../src/core/spend.ts';
import { hydrateStory } from '../src/core/storage.ts';
import type { GenerateResponse, Story, Turn, Usage } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';
import { makeDevice, makeServer } from './sn008-vault-harness.ts';

const PASSWORD = 'synthetic library password';
const usage = (promptTokens: number, completionTokens: number): Usage => ({ promptTokens, completionTokens, totalTokens: null, cacheReadTokens: null, cacheWriteTokens: null, cost: null, costUsd: null, diagnostics: {} });
const reply = (at: number, extra: Partial<Turn> = {}): Turn => ({ ...authoredOpening('Rain.', at), kind: 'action', input: 'Look', source: 'api', ...extra });
const story = (extra: Partial<Story> = {}): Story => ({ ...createSampleStory(), createdAt: 1000, updatedAt: 9000, ...extra });
const titles = (list: LibraryStory[]) => list.map((s) => s.title);

describe('an empty library', () => {
  it('means a first run only once both lists of the server are known', () => {
    const list = (listed: boolean, failed = false) => ({ on: true, listed, failed }), off = { on: false, listed: false, failed: false };
    expect(serverStories('checking', off, off)).toBe('waiting');
    expect(serverStories('down', off, off)).toBe('unreachable');
    expect(serverStories('up', list(true), list(false))).toBe('waiting');
    expect(serverStories('up', list(false), list(true))).toBe('waiting');
    expect(serverStories('up', list(false, true), list(true))).toBe('unreachable');
    // What was listed stays known if the server goes away later.
    expect(serverStories('up', list(true, true), list(true))).toBe('known');
  });
});

describe('library order', () => {
  it('dates a story by its last reply, not by its last change', async () => {
    const fresh = story();
    expect([lastReplyAt(fresh), storyStats(fresh).playedAt]).toEqual([undefined, undefined]);
    // A package can bring turns its author wrote.
    expect(storyStats({ ...fresh, turns: [fresh.turns[0]!, reply(5000, { source: 'author' })] }).playedAt).toBeUndefined();
    expect(lastReplyAt({ ...fresh, turns: [{ ...fresh.turns[0]!, source: 'api', createdAt: 2000 }] })).toBe(2000);
    const played = { ...fresh, turns: [fresh.turns[0]!, reply(5000)] };
    expect(storyStats(played)).toMatchObject({ turns: 2, playedAt: 5000 });
    // A retry is play. Editing the story later is not.
    const retried = { ...played, turns: [fresh.turns[0]!, reply(5000, { swipes: [{ createdAt: 5000 }, { createdAt: 7000 }] as Turn['swipes'] })] };
    expect(storyStats({ ...retried, title: 'Renamed', updatedAt: 99_000 }).playedAt).toBe(7000);
    // Starting again does not make the story look unplayed.
    const again = await addOpenPlaythrough(played, freshStart(played).story);
    expect(storyStats(again)).toMatchObject({ turns: 1, playthroughs: 2, playedAt: 5000 });
    expect(storyStats(hydrateStory(JSON.parse(JSON.stringify(again)))!).playedAt).toBe(5000);
  });

  it('measures everything a story holds once', () => {
    const base = story();
    const size = (s: Story) => storyStats(s).tokens;
    expect(size(base)).toBeGreaterThan(300);
    expect(size({ ...base, premise: `${base.premise}${'x'.repeat(400)}` }) - size(base)).toBe(100);
    expect(size({ ...base, turns: [...base.turns, reply(1, { input: 'x'.repeat(100), narration: 'y'.repeat(300) })] }) - size(base)).toBe(100);
    // The first turn repeats one of the openings.
    const text = base.turns[0]!.narration;
    expect(size({ ...base, openings: [{ id: 'op_one', title: 'One', narration: text }] })).toBe(size(base));
  });

  it('counts tokens used from now on, and recovers them for stories saved before', () => {
    const ok = (raw: object) => ({ response: { ok: true, usage: raw, providerExtras: {} } as unknown as GenerateResponse });
    const spent = applySpend(story({ spend: emptyLedger(0) }), [ok({ prompt_tokens: 900, completion_tokens: 100 }), ok({ prompt_tokens: 5, completion_tokens: 5, total_tokens: 2000 }), { response: null }]);
    expect(storyStats(spent).used).toBe(3000);
    // Deleting the replies does not lower it, and moving a story into another adds both.
    expect(storyStats({ ...spent, turns: [] }).used).toBe(3000);
    expect(addLedgers(spent.spend, spent.spend)!.tokens).toBe(6000);
    const { tokens: _none, ...before } = emptyLedger(0);
    const version = (...rounds: object[]) => ({ narration: 'Rain.', reasoning: null, toolEvents: [], exchange: [], rounds, usage: null, model: 'm', createdAt: 1, guidance: '', after: null });
    const old = story({ spend: before, turns: [reply(1, { swipes: [version({ usage: usage(10, 1) }), version({ usage: usage(20, 2) }, { usage: null })] as unknown as Turn['swipes'] }), reply(2, { rounds: [{ usage: usage(100, 7) }] as unknown as Turn['rounds'] })] });
    expect(storyStats(hydrateStory(JSON.parse(JSON.stringify(old)))!).used).toBe(140);
  });

  it('sorts both ways, with numbers in names in order and unknown values last', () => {
    const s = (title: string, tokens?: number, playedAt?: number, extra: Partial<LibraryStory> = {}): LibraryStory => ({ id: title, title, createdAt: 1, updatedAt: 1, ...(tokens === undefined ? {} : { tokens, used: tokens * 10, turns: tokens / 10 }), ...(playedAt ? { playedAt } : {}), ...extra });
    const list = [s('Tale 10', 30, 500), s('locked'), s('tale 2', 10, 900), s('Alba', 20), s('Zenith', 40, 100)];
    expect(titles(sortLibrary(list, { by: 'name', dir: 'asc' }))).toEqual(['Alba', 'locked', 'tale 2', 'Tale 10', 'Zenith']);
    expect(titles(sortLibrary(list, { by: 'name', dir: 'desc' }))).toEqual(['Zenith', 'Tale 10', 'tale 2', 'locked', 'Alba']);
    for (const by of ['size', 'used', 'turns'] as const) {
      expect(titles(sortLibrary(list, { by, dir: 'desc' }))).toEqual(['Zenith', 'Tale 10', 'Alba', 'tale 2', 'locked']);
      expect(titles(sortLibrary(list, { by, dir: 'asc' }))).toEqual(['tale 2', 'Alba', 'Tale 10', 'Zenith', 'locked']);
    }
    expect(titles(sortLibrary(list, { by: 'played', dir: 'asc' }))).toEqual(['Zenith', 'Tale 10', 'tale 2', 'Alba', 'locked']);
    expect(titles(recentlyPlayed(list))).toEqual(['tale 2', 'Tale 10', 'Zenith']);
    // Before a locked story has been opened here, a change after its creation is the best clue there is.
    expect(playedAt(s('locked', undefined, undefined, { createdAt: 1, updatedAt: 100_000 }))).toBe(100_000);
    // The server tells how many turns a story has before it is on this device.
    expect(playedAt(s('empty', undefined, undefined, { createdAt: 1, updatedAt: 100_000, turns: 0 }))).toBeNull();
  });

  it('updates one entry when a story is saved, without reading the rest of the library again', async () => {
    const backend = createMemoryLocalStoryBackend();
    let reads = 0, hold: Promise<void> | null = null;
    const c = createLocalStoryController({ remote: null, saveDelayMs: 1, backend: { ...backend, async list() { reads++; const all = await backend.list(); await hold; return all; } } });
    await c.start();
    const [a, b] = [story({ title: 'A' }), story({ title: 'B' })];
    await c.create(a); await c.create(b);
    await c.open(a.id);
    const save = async (turns: Turn[]) => {
      const o = c.getSnapshot().open!;
      c.update(o.epoch, { ...o.story, turns, updatedAt: Date.now() + 1000 * turns.length });
      return c.flush();
    };
    const before = reads;
    expect((await save([...a.turns, reply(5000)])).ok).toBe(true);
    expect(reads).toBe(before);
    expect(c.getSnapshot().stories.map((s) => [s.title, s.turns, s.playedAt])).toEqual([['A', 2, 5000], ['B', 1, undefined]]);

    // A list that was already being read does not undo a later save.
    let release = () => {};
    hold = new Promise<void>((r) => { release = r; });
    const reading = c.refresh();
    await save([...a.turns, reply(5000), reply(6000)]);
    hold = null; release();
    await reading;
    expect(c.getSnapshot().stories[0]).toMatchObject({ title: 'A', turns: 3, playedAt: 6000 });

    // Nor does it bring a deleted story back.
    hold = new Promise<void>((r) => { release = r; });
    const late = c.refresh(), removed = c.remove(b.id);
    await new Promise((r) => setTimeout(r, 5));
    hold = null; release();
    await Promise.all([late, removed]);
    expect(c.getSnapshot().stories.map((s) => s.title)).toEqual(['A']);
  });

  it('keeps the numbers of a protected story on this device only, until it is deleted', async () => {
    const server = makeServer();
    try {
      const here = makeDevice(server), there = makeDevice(server);
      const entry = (d: typeof here) => d.ctl.getSnapshot().library.find((x) => x.id === played.id)!;
      const played = story({ turns: [...story().turns, reply(5000)] });
      const online = async (d: typeof here) => {
        await d.ctl.start();
        d.ctl.setRemote(true);
        // Going online starts a sync of its own.
        while (d.ctl.getSnapshot().busy || d.ctl.getSnapshot().sync.state === 'running') await new Promise((r) => setTimeout(r, 5));
      };
      await online(here);
      expect(await here.ctl.create({ story: played, password: PASSWORD, recovery: false })).toMatchObject({ ok: true });
      expect(entry(here)).toMatchObject({ turns: 2, playedAt: 5000, tokens: storyStats(played).tokens });
      await here.ctl.sync();
      await online(there);
      expect(entry(there).tokens).toBeUndefined();
      expect(JSON.stringify(server.files())).not.toMatch(/playedAt|"turns"|"tokens"/);

      // Played on the other device: the date moves here too, before opening it.
      await there.ctl.unlock(played.id, PASSWORD);
      expect(entry(there)).toMatchObject({ turns: 2, playedAt: 5000 });
      const open = there.ctl.getSnapshot().open!;
      there.ctl.update(open.epoch, { ...open.story, turns: [...open.story.turns, reply(8000)] });
      await there.ctl.lock(); await there.ctl.sync(); await here.ctl.sync();
      expect(entry(there)).toMatchObject({ turns: 3, playedAt: 8000 });
      expect(entry(here)).toMatchObject({ turns: 2, playedAt: entry(here).updatedAt });
      await here.ctl.unlock(played.id, PASSWORD);
      expect(entry(here)).toMatchObject({ turns: 3, playedAt: 8000 });
      await here.ctl.lock();
      expect((await here.ctl.remove(played.id)).ok).toBe(true);
      expect(here.storage.getItem('sillynexus.vault.stats.v1')).toBe('{}');
      await there.ctl.clearDevice();
      expect(there.storage.getItem('sillynexus.vault.stats.v1')).toBeNull();
    } finally { server.cleanup(); }
  });
});
