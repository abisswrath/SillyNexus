import { afterEach, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { CLIENT_FORMAT, CLIENT_HEADER } from '../src/api.ts';
import { resolveConfig } from '../server/auth.ts';
import { createRemoteControl, type RemoteDeps } from '../server/remote.ts';
import { isLocalModelEndpoint } from '../src/core/endpoint.ts';
import { createLocalStoryController, createMemoryLocalStoryBackend, type LocalStoryController, type PlainStoryRemote } from '../src/core/localStories.ts';
import { addOpenPlaythrough, freshStart, openPlaythrough, playthroughList } from '../src/core/playthroughs.ts';
import { createVaultController } from '../src/core/vaultController.ts';
import { createMemoryBackend, createVaultStore } from '../src/core/vaultStore.ts';
import { initialProtectionMode } from '../src/components/ProtectionChoice.tsx';
import { executeCustomFunction, customToolSchemas } from '../src/core/mechanics/custom.ts';
import { defaultMechanics } from '../src/core/mechanics/index.ts';
import { executeCalls } from '../src/core/mechanics/execute.ts';
import { applyDraftBatchEdits } from '../src/core/storyArchitect.ts';
import { DEFAULT_PLAY_STYLE } from '../src/core/playStyle.ts';
import { hydrateStory } from '../src/core/storage.ts';
import type { Story, Turn } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const servers: Server[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
});

async function startTestApp(opts: Parameters<typeof createApp>[0] = {}): Promise<{ base: string; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'sn-plain-'));
  dirs.push(dir);
  const app = createApp({ dataDir: dir, ...opts });
  servers.push(app);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  return { base: `http://127.0.0.1:${(app.address() as AddressInfo).port}`, dir };
}

function remoteClient(base: string): PlainStoryRemote {
  const h = { origin: base };
  return {
    async listPlainStories() {
      const r = await fetch(`${base}/api/plain-stories`, { headers: h });
      const j = await r.json() as { stories?: []; deleted?: [] };
      return r.ok ? { ok: true, stories: j.stories ?? [], deleted: j.deleted ?? [] } : { ok: false, status: r.status, message: 'err' };
    },
    async getPlainStory(id) {
      const r = await fetch(`${base}/api/plain-stories/${encodeURIComponent(id)}`, { headers: h });
      const j = await r.json() as { story?: unknown };
      return r.ok ? { ok: true, story: j.story } : { ok: false, status: r.status, message: 'err' };
    },
    async putPlainStory(id, story, force, rev) {
      const r = await fetch(`${base}/api/plain-stories/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { ...h, 'content-type': 'application/json' },
        body: JSON.stringify({ story, ...(force ? { force: true } : {}), ...(rev !== undefined ? { base: rev } : {}) }),
      });
      const j = await r.json() as { updatedAt?: number };
      return r.ok ? { ok: true, updatedAt: j.updatedAt ?? Date.now() } : { ok: false, status: r.status, message: 'err' };
    },
    async deletePlainStory(id, at) {
      const r = await fetch(`${base}/api/plain-stories/${encodeURIComponent(id)}${at === undefined ? '' : `?at=${at}`}`, { method: 'DELETE', headers: h });
      return r.ok ? { ok: true } : { ok: false, status: r.status, message: 'err' };
    },
    async missingPlainMedia(storyId, ids) {
      const r = await fetch(`${base}/api/plain-stories/${encodeURIComponent(storyId)}/media/missing`, {
        method: 'POST',
        headers: { ...h, 'content-type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      const j = await r.json() as { missing?: string[] };
      return r.ok ? { ok: true, missing: j.missing ?? [] } : { ok: false, status: r.status };
    },
    async putPlainMedia(storyId, mediaId, type, bytes) {
      const r = await fetch(`${base}/api/plain-stories/${encodeURIComponent(storyId)}/media/${encodeURIComponent(mediaId)}`, {
        method: 'PUT',
        headers: { ...h, 'content-type': type },
        body: bytes as BodyInit,
      });
      return r.ok;
    },
    async getPlainMedia(storyId, mediaId) {
      const r = await fetch(`${base}/api/plain-stories/${encodeURIComponent(storyId)}/media/${encodeURIComponent(mediaId)}`, { headers: h });
      if (!r.ok) return null;
      return { type: r.headers.get('content-type') || 'image/png', bytes: new Uint8Array(await r.arrayBuffer()) };
    },
  };
}

/** What the tabs of one browser share: the stored stories and the notes about the server. */
function newBrowser() {
  const notes = new Map<string, string>();
  return {
    backend: createMemoryLocalStoryBackend(),
    storage: { getItem: (k: string) => notes.get(k) ?? null, setItem: (k: string, v: string) => { notes.set(k, v); }, removeItem: (k: string) => { notes.delete(k); } },
  };
}
/** A server whose answers can be held back, for all stories or for one. `asked` lists every call in order. */
function slowServer(base: string) {
  const held = new Map<string, { until: Promise<void>; free: () => void }>(), asked: string[] = [];
  const remote = Object.fromEntries(Object.entries(remoteClient(base)).map(([name, call]) => [name, async (...args: unknown[]) => {
    asked.push(`${name} ${String(args[0])}`);
    await (held.get(`${name} ${String(args[0])}`) ?? held.get(name))?.until;
    return (call as (...a: unknown[]) => Promise<unknown>)(...args);
  }])) as unknown as PlainStoryRemote;
  return {
    remote, asked,
    hold: (what: string) => { let free = () => {}; held.set(what, { until: new Promise<void>((resolve) => { free = resolve; }), free }); },
    release: (what: string) => { held.get(what)!.free(); held.delete(what); },
  };
}
/** Another device, unless it is given the browser of an earlier one. */
async function newDevice(base: string, opts: Parameters<typeof createLocalStoryController>[0] = {}): Promise<LocalStoryController> {
  const c = createLocalStoryController({ ...newBrowser(), remote: remoteClient(base), saveDelayMs: 1, ...opts });
  await c.start();
  c.setRemote(true);
  await c.sync();
  return c;
}
const turn = (id: string): Turn => ({
  id, kind: 'action', source: 'api', input: `Say ${id}`, narration: `${id} happens.`, reasoning: null, toolEvents: [], exchange: [], rounds: [], usage: null, model: null,
  createdAt: Date.now(), snapshot: null, prefixHash: null, firstDiff: null,
});
const story = (c: LocalStoryController) => c.getSnapshot().open!.story;
const newer = (c: LocalStoryController) => c.getSnapshot().open!.newer;
/** Saves on this device only. Two devices never save in the same millisecond, so the tests do not either. */
const save = async (c: LocalStoryController, make: (s: Story) => Story | Promise<Story>) => {
  await new Promise((resolve) => setTimeout(resolve, 3));
  const next = { ...await make(story(c)), updatedAt: Date.now() };
  c.update(c.getSnapshot().open!.epoch, next);
  return c.flush();
};
const add = (id: string) => (s: Story): Story => ({ ...s, turns: [...s.turns, turn(id)] });
/** The upload goes on in the background; a sync waits for it. */
const edit = async (c: LocalStoryController, make: Parameters<typeof save>[1]) => { await save(c, make); await c.sync(); };
const say = (c: LocalStoryController, id: string) => edit(c, add(id));
const stored = async (base: string, id: string) => ((await remoteClient(base).getPlainStory(id)) as { story: Story }).story;
const storedTurns = async (base: string, id: string) => (await stored(base, id)).turns.map((t) => t.id);
const turnIds = (c: LocalStoryController) => story(c).turns.map((t) => t.id);
const runs = (c: LocalStoryController) => playthroughList(story(c)).map((p) => [p.name, p.last, p.active]);

describe('two devices that play on from the same save', () => {
  const copies = async (dir: string) => (await readdir(join(dir, 'plain'))).filter((n) => n.includes('.conflict-'));

  it('opens the stored version on Reload and keeps the refused turns as a playthrough', async () => {
    const { base, dir } = await startTestApp();
    const pc = await newDevice(base);
    await pc.create({ ...createSampleStory(false), turns: [turn('start')] }, [], true);
    const phone = await newDevice(base);
    await phone.open(story(pc).id);

    await say(pc, 'pc1');
    phone.setRemote(false);
    await say(phone, 'phone1');
    phone.setRemote(true);
    await phone.sync();
    expect(phone.getSnapshot().open?.newer).toBe(true);
    await say(phone, 'phone2');
    // The server keeps what it refused, once, and not another copy of what it already has.
    const [copy, ...more] = await copies(dir);
    expect(more).toEqual([]);
    expect(await readFile(join(dir, 'plain', copy!), 'utf8')).toContain('phone2 happens.');

    const reloaded = await phone.reloadOpen();
    expect(reloaded.ok && reloaded.value).toContain('“Playthrough 1 (unsynced turns)”');
    const both = [['Playthrough 1', 'pc1 happens.', true], ['Playthrough 1 (unsynced turns)', 'phone2 happens.', false]];
    expect(runs(phone)).toEqual(both);
    await phone.sync();
    await pc.sync();
    expect(runs(pc)).toEqual(both);
    expect((await openPlaythrough(story(pc), playthroughList(story(pc))[1]!.id)).turns.map((t) => t.id)).toEqual(['start', 'phone1', 'phone2']);
    // Both devices agree again, so playing on brings no further copies.
    await say(phone, 'phone3');
    await pc.sync();
    expect([pc.getSnapshot().open?.newer, phone.getSnapshot().open?.newer, runs(pc).length]).toEqual([false, false, 2]);

    await pc.remove(story(pc).id);
    expect(await copies(dir)).toEqual([]);
  });

  /** The same save open on both, with one more turn played on the computer. */
  const apart = async (extra: Partial<Story> = {}) => {
    const { base } = await startTestApp();
    const pc = await newDevice(base);
    await pc.create({ ...createSampleStory(false), turns: [turn('start')], ...extra }, [], true);
    const phone = await newDevice(base);
    await phone.open(story(pc).id);
    phone.setRemote(false);
    await say(pc, 'pc1');
    return { pc, phone };
  };

  it('keeps a playthrough created here, and adds none when only a setting differs', async () => {
    const { pc, phone } = await apart();
    await edit(phone, (s) => addOpenPlaythrough(s, freshStart(s).story, 'Night road'));
    await say(phone, 'night1');
    phone.setRemote(true);
    await phone.sync();
    // The run left behind is complete on the server, so only the new one is added.
    expect(await phone.reloadOpen()).toEqual({ ok: true, value: 'What you played only here was kept in Playthroughs: “Night road”.' });
    expect(runs(phone)).toEqual([['Playthrough 1', 'pc1 happens.', true], ['Night road', 'night1 happens.', false]]);

    await phone.sync();
    await pc.sync();
    phone.setRemote(false);
    await edit(phone, (s) => ({ ...s, premise: 'Another premise.' }));
    await say(pc, 'pc2');
    phone.setRemote(true);
    await phone.sync();
    expect(phone.getSnapshot().open?.newer).toBe(true);
    // No turns, so no playthrough. It does say what is gone.
    expect(await phone.reloadOpen()).toEqual({ ok: true, value: 'Your changes to Custom prompts here were replaced by the newer version.' });
    expect(runs(phone)).toEqual([['Playthrough 1', 'pc2 happens.', true], ['Night road', 'night1 happens.', false]]);

    // Another version of a reply counts too, even with the first one on screen.
    phone.setRemote(false);
    await edit(phone, (s) => ({ ...s, turns: s.turns.map((t) => (t.id === 'pc2' ? { ...t, swipes: [{ ...t, narration: 'It rains instead.' }] as unknown as Turn['swipes'] } : t)) }));
    await say(pc, 'pc3');
    phone.setRemote(true);
    await phone.sync();
    const kept = await phone.reloadOpen();
    expect(kept.ok && kept.value).toContain('“Playthrough 1 (unsynced turns)”');
  });

  it('names what Reload replaced here, also after the page was closed, and nothing else', async () => {
    const { base } = await startTestApp();
    const pc = await newDevice(base);
    await pc.create({ ...createSampleStory(false), turns: [turn('start')] }, [], true);
    const id = story(pc).id, browser = newBrowser(), notes = (text: string) => (s: Story): Story => ({ ...s, cast: s.cast.map((x, i) => (i ? x : { ...x, notes: text })) });
    const phone = await newDevice(base, browser);
    await phone.open(id);
    phone.setRemote(false);
    // One change that both make, and two only the phone makes.
    await edit(phone, (s) => ({ ...s, premise: 'The same premise.' }));
    await edit(phone, notes('Afraid of deep water.'));
    await edit(phone, (s) => ({ ...s, codex: s.codex.slice(1) }));
    await edit(pc, (s) => ({ ...add('pc1')(s), premise: 'The same premise.', coreMemories: ['Only on the computer.'] }));

    const later = await newDevice(base, browser);
    await later.open(id);
    expect(newer(later)).toBe(true);
    expect(await later.reloadOpen()).toEqual({ ok: true, value: 'Your changes to Protagonist & cast and Codex & lore here were replaced by the newer version.' });

    // What was played here is kept with its characters, but a story has one title for all its playthroughs.
    await later.sync();
    await pc.sync();
    later.setRemote(false);
    await edit(later, (s) => ({ ...notes('Learned to swim.')(add('phone1')(s)), title: 'Deep water' }));
    await say(pc, 'pc2');
    later.setRemote(true);
    await later.sync();
    const reloaded = await later.reloadOpen();
    expect(reloaded.ok && reloaded.value).toBe('What you played only here was kept in Playthroughs: “Playthrough 1 (unsynced turns)”. Your changes to the title here were replaced by the newer version.');
  });

  it('never sends a queued older version over what Reload just opened', async () => {
    const { base } = await startTestApp();
    const line = slowServer(base);
    const pc = await newDevice(base);
    await pc.create({ ...createSampleStory(false), turns: [turn('start')] }, [], true);
    const id = story(pc).id;
    const phone = await newDevice(base, { remote: line.remote });
    await phone.open(id);
    await say(pc, 'pc1');
    line.hold('putPlainStory');
    // Two settings changed: one upload is on its way and the other one waits for it.
    for (const premise of ['One.', 'Two.']) await save(phone, (s) => ({ ...s, premise }));
    expect((await phone.reloadOpen()).ok).toBe(true);
    line.release('putPlainStory');
    await phone.sync();
    await pc.sync();
    expect([await storedTurns(base, id), turnIds(pc), turnIds(phone)]).toEqual(Array(3).fill(['start', 'pc1']));
  });

  it('shows a refused version after the story was closed and opened again', async () => {
    const { base } = await startTestApp();
    const line = slowServer(base);
    const pc = await newDevice(base);
    await pc.create({ ...createSampleStory(false), turns: [turn('start')] }, [], true);
    const phone = await newDevice(base, { remote: line.remote });
    await phone.open(story(pc).id);
    line.hold('putPlainStory');
    await save(phone, add('phone1'));
    await say(pc, 'pc1');
    await phone.close();
    await phone.open(story(pc).id);
    line.release('putPlainStory');
    await vi.waitFor(() => expect(newer(phone)).toBe(true));
  });

  it('does not take a story played during a long sync for an older one', async () => {
    const { base } = await startTestApp();
    const line = slowServer(base);
    const pc = await newDevice(base);
    await pc.create({ ...createSampleStory(false), turns: [turn('start')] }, [], false);
    const id = pc.getSnapshot().stories[0]!.id;
    const phone = await newDevice(base, { remote: line.remote });
    await phone.open(id);
    await pc.create({ ...createSampleStory(false), id: 's_large' }, [], false);
    line.hold('getPlainStory s_large');
    const syncing = phone.sync();
    await save(phone, add('phone1'));
    await vi.waitFor(async () => expect(await storedTurns(base, id)).toEqual(['start', 'phone1']));
    line.release('getPlainStory s_large');
    await syncing;
    await say(phone, 'phone2');
    expect([await storedTurns(base, id), newer(phone)]).toEqual([['start', 'phone1', 'phone2'], false]);
  });

  it('keeps the story open while a reply is being written, even if it was deleted elsewhere', async () => {
    const { pc, phone } = await apart();
    const id = story(pc).id;
    let writing = true;
    pc.holdWhile(() => writing);
    phone.setRemote(true);
    await phone.remove(id);
    await pc.sync();
    writing = false;
    await say(pc, 'pc2');
    expect([turnIds(pc), newer(pc)]).toEqual([['start', 'pc1', 'pc2'], false]);
    await phone.sync();
    expect(phone.getSnapshot().stories.map((s) => s.id)).toEqual([id]);
  });

  it('loses nothing without a connection, without room, or when the story was deleted elsewhere', async () => {
    const full = Array.from({ length: 49 }, (_, i) => ({ id: `pt_${i}`, name: `Run ${i}`, createdAt: i, updatedAt: i, turns: 1, last: '', media: [], data: 'AAAA' }));
    const { pc, phone } = await apart({ playthroughs: full });
    await say(phone, 'phone1');
    phone.setRemote(true);
    await phone.sync();
    phone.setRemote(false);
    expect(await phone.reloadOpen()).toMatchObject({ ok: false });
    expect([phone.getSnapshot().open?.newer, story(phone).turns.at(-1)?.id]).toEqual([true, 'phone1']);

    phone.setRemote(true);
    await phone.sync();
    const reloaded = await phone.reloadOpen();
    expect(reloaded.ok && reloaded.value).toContain('separate story');
    expect([story(phone).turns.at(-1)?.id, story(phone).playthroughs?.length]).toEqual(['pc1', 49]);
    const apartFrom = phone.getSnapshot().stories.find((s) => s.title.endsWith('(unsynced turns)'))!;
    await phone.sync();

    const id = story(pc).id;
    await pc.sync();
    phone.setRemote(false);
    await say(phone, 'phone2');
    await pc.remove(id);
    phone.setRemote(true);
    await phone.sync();
    expect(phone.getSnapshot().open?.newer).toBe(true);
    const kept = await phone.reloadOpen();
    expect(kept.ok && kept.value).toContain('deleted in another tab or device');
    await phone.sync();
    await pc.sync();
    expect(pc.getSnapshot().stories.map((s) => s.id).sort()).toEqual([apartFrom.id, id].sort());
    await pc.open(id);
    expect(story(pc).turns.map((t) => t.id)).toEqual(['start', 'pc1', 'phone2']);
    await pc.open(apartFrom.id);
    expect(turnIds(pc)).toEqual(['start', 'phone1']);
  });

  it('waits for a reply being written, copes with a clock that runs ahead, and trusts dates over lost notes', async () => {
    const { base } = await startTestApp();
    const mine = newBrowser();
    const pc = await newDevice(base, mine);
    await pc.create({ ...createSampleStory(false), turns: [turn('start')] }, [], true);
    const id = story(pc).id;
    const phone = await newDevice(base);
    await phone.open(id);

    // The clock of the phone runs an hour ahead. Playing in turns is still no conflict.
    phone.update(phone.getSnapshot().open!.epoch, { ...add('phone1')(story(phone)), updatedAt: Date.now() + 3_600_000 });
    await phone.flush();
    await phone.sync();
    await pc.sync();
    await say(pc, 'pc1');
    await phone.sync();
    expect([turnIds(phone), newer(pc), newer(phone)]).toEqual([['start', 'phone1', 'pc1'], false, false]);

    let writing = true;
    pc.holdWhile(() => writing);
    await say(phone, 'phone2');
    await pc.sync();
    expect([turnIds(pc), newer(pc)]).toEqual([['start', 'phone1', 'pc1'], true]);
    // The reply is finished and saved, whatever the phone did.
    writing = false;
    await say(pc, 'pc2');
    expect((await pc.reloadOpen()).ok).toBe(true);
    const both = [['Playthrough 1', 'phone2 happens.', true], ['Playthrough 1 (unsynced turns)', 'pc2 happens.', false]];
    expect(runs(pc)).toEqual(both);
    await pc.sync();
    await phone.sync();
    expect(runs(phone)).toEqual(both);

    // An older page saved here and left no note that the server had not seen it.
    await pc.close();
    const last = (await mine.backend.getStory(id))!;
    await mine.backend.putStory({ ...add('older1')(last), updatedAt: last.updatedAt + 1 });
    await say(phone, 'phone3');
    await phone.sync();
    await say(phone, 'phone4');
    await pc.sync();
    await pc.open(id);
    expect([turnIds(pc).at(-1), newer(pc)]).toEqual(['older1', true]);
    await pc.reloadOpen();
    expect(runs(pc).map(([, last]) => last)).toEqual(['phone4 happens.', 'pc2 happens.', 'older1 happens.']);
  });
});

describe('when this browser cannot use its storage', () => {
  it('leaves no images behind when a story cannot be stored', async () => {
    const stored = createMemoryLocalStoryBackend(), pic = picture(1);
    const c = createLocalStoryController({ backend: { ...stored, putStory: async () => { throw new Error('Browser storage is full.'); } }, remote: null });
    expect(await c.create({ ...createSampleStory(false), id: 's_full', cover: pic.id }, [pic], false)).toMatchObject({ ok: false, message: 'Browser storage is full.' });
    expect(await stored.mediaIds('s_full')).toEqual([]);
  });

  it('keeps the library it could read last, and says that it cannot read it now', async () => {
    const stored = createMemoryLocalStoryBackend();
    let broken = true;
    const read = <A extends unknown[], R>(f: (...args: A) => Promise<R>) => async (...args: A) => { if (broken) throw new Error('Connection to Indexed Database server lost.'); return f(...args); };
    const c = createLocalStoryController({ backend: { ...stored, list: read(stored.list), getStory: read(stored.getStory), rev: read(stored.rev) }, remote: null, saveDelayMs: 1 });
    await stored.putStory({ ...createSampleStory(false), id: 's_a' });
    await c.start();
    // Nothing is known yet, which is not the same as an empty library.
    expect([c.getSnapshot().ready, c.getSnapshot().problem?.includes('cannot read')]).toEqual([false, true]);
    broken = false;
    await c.refresh();
    expect([c.getSnapshot().ready, c.getSnapshot().problem, cards(c).length]).toEqual([true, undefined, 1]);
    broken = true;
    await c.refresh();
    expect([c.getSnapshot().problem?.includes('cannot read'), cards(c).length]).toEqual([true, 1]);
    expect(await c.open('s_a')).toMatchObject({ ok: false });
  });

  it('goes back to the stored version if the player gives up the changes', async () => {
    const stored = createMemoryLocalStoryBackend();
    let full = false;
    const c = createLocalStoryController({ backend: { ...stored, putStory: async (s, over) => { if (full) throw new Error('Browser storage is full.'); return stored.putStory(s, over); } }, remote: null, saveDelayMs: 1 });
    await c.create({ ...createSampleStory(false), turns: [turn('start')] }, [], true);
    const id = story(c).id;
    full = true;
    expect(await save(c, add('lost'))).toMatchObject({ ok: false, message: 'Browser storage is full.' });
    expect((await c.close()).ok).toBe(false);
    c.discard();
    await c.open(id);
    expect([turnIds(c), c.getSnapshot().open!.save.state]).toEqual([['start'], 'saved']);
  });
});

describe('two tabs of one browser', () => {
  const twoTabs = async () => {
    const { base } = await startTestApp();
    const browser = newBrowser(), line = slowServer(base);
    const one = await newDevice(base, browser);
    await one.create({ ...createSampleStory(false), turns: [turn('start')] }, [], true);
    const id = story(one).id;
    const two = await newDevice(base, { ...browser, remote: line.remote });
    await two.open(id);
    return { one, two, line, id, server: () => stored(base, id) };
  };

  it('follows what the other one played, also after it changes playthrough or is deleted', async () => {
    const { one, two, server } = await twoTabs();
    await say(one, 'one1');
    await two.sync();
    await say(two, 'two1');
    await one.sync();
    expect([turnIds(one), newer(one), newer(two)]).toEqual([['start', 'one1', 'two1'], false, false]);
    expect((await server()).turns.map((t) => t.id)).toEqual(['start', 'one1', 'two1']);

    await edit(one, (s) => addOpenPlaythrough(s, freshStart(s).story, 'Night road'));
    await two.sync();
    await say(two, 'two2');
    expect((await server()).playthroughs?.map((p) => p.turns)).toEqual([3]);

    await one.remove(story(one).id);
    await two.sync();
    expect(two.getSnapshot().open).toBeNull();
  });

  it('keeps both when each one plays without seeing the other, even without a server', async () => {
    const { one, two, server } = await twoTabs();
    for (const c of [one, two]) c.setRemote(false);
    await say(one, 'one1');
    expect((await save(two, add('two1'))).ok).toBe(false);
    expect(newer(two)).toBe(true);
    expect((await two.reloadOpen()).ok).toBe(true);
    expect(runs(two)).toEqual([['Playthrough 1', 'one1 happens.', true], ['Playthrough 1 (unsynced turns)', 'two1 happens.', false]]);

    // Leaving the story instead of reloading it keeps them too.
    await one.sync();
    await save(two, add('two2'));
    await save(one, add('one2'));
    const left = await one.close();
    expect(left.ok && left.value).toContain('kept in Playthroughs');
    for (const c of [one, two]) { c.setRemote(true); await c.sync(); }
    expect(runs(two)).toEqual([
      ['Playthrough 1', 'two2 happens.', true], ['Playthrough 1 (unsynced turns)', 'two1 happens.', false], ['Playthrough 1 (unsynced turns 2)', 'one2 happens.', false],
    ]);
    await one.open(story(two).id);
    expect((await server()).playthroughs).toHaveLength(2);
    expect([newer(one), newer(two)]).toEqual([false, false]);
  });

  it('loses nothing if the other one plays, or the story is left, while Reload waits for the server', async () => {
    const { one, two, line, id } = await twoTabs();
    await say(one, 'one1');
    expect((await save(two, add('two1'))).ok).toBe(false);
    line.hold('getPlainStory');
    const reloading = two.reloadOpen();
    await say(one, 'one2');
    const focused = two.sync(), leaving = two.close();
    line.release('getPlainStory');
    expect((await reloading).ok && (await leaving).ok).toBe(true);
    await focused;
    await two.open(id);
    expect(runs(two)).toEqual([['Playthrough 1', 'one2 happens.', true], ['Playthrough 1 (unsynced turns)', 'two1 happens.', false]]);
  });

  it('keeps a story deleted in one tab without a connection if the other one goes on with it', async () => {
    const { one, two, id, server } = await twoTabs();
    one.setRemote(false);
    await one.remove(id);
    expect((await save(two, add('two1'))).ok).toBe(false);
    expect((await two.reloadOpen()).ok).toBe(true);
    one.setRemote(true);
    for (const c of [two, one]) await c.sync();
    expect((await server()).playthroughs?.map((p) => p.last)).toEqual(['two1 happens.']);
    expect(one.getSnapshot().stories.map((s) => s.id)).toEqual([id]);
  });
});

const picture = (n: number) => ({ id: String(n).repeat(32), type: 'image/png', bytes: new Uint8Array(TINY_PNG) });
/** Where the cards say each story is, and whether the server still lacks something of it. */
const cards = (c: LocalStoryController) => c.getSnapshot().stories.map((s) => [s.id, s.stored, s.unsent ?? false]);

describe('a device that has nothing yet', () => {
  /** Three stories, the newest one last, each with a cover and a background. */
  const shelf = async () => {
    const { base } = await startTestApp();
    const pc = await newDevice(base);
    for (const [i, id] of ['s_old', 's_mid', 's_new'].entries()) {
      const cover = picture(2 * i + 1), quay = picture(2 * i + 2);
      await pc.create({ ...createSampleStory(false), id, turns: [turn(id)], cover: cover.id, backgrounds: [{ label: 'Quay', media: quay.id }] }, [cover, quay], false);
      await new Promise((resolve) => setTimeout(resolve, 3));
    }
    const browser = newBrowser(), line = slowServer(base);
    const phone = createLocalStoryController({ ...browser, remote: line.remote, saveDelayMs: 1 });
    await phone.start();
    return { base, browser, line, phone };
  };
  const everything = [['s_new', 'both', false], ['s_mid', 'both', false], ['s_old', 'both', false]];

  it('lists what the server has at once, and opens any story before the others have arrived', async () => {
    const { line, phone } = await shelf();
    line.hold('getPlainStory s_new');
    phone.setRemote(true);
    await vi.waitFor(() => expect(cards(phone)).toEqual([['s_new', 'server', false], ['s_mid', 'server', false], ['s_old', 'server', false]]));
    expect(phone.getSnapshot().listed).toBe(true);
    expect((await phone.open('s_old')).ok).toBe(true);
    expect(turnIds(phone)).toEqual(['s_old']);
    // Its images come while it is open.
    await vi.waitFor(() => expect(phone.mediaUrl(picture(2).id)).toMatch(/^blob:/));
    line.release('getPlainStory s_new');
    await phone.sync();
    expect(cards(phone)).toEqual(everything);
  });

  it('brings the stories first, newest first, and their images later, even after the page was closed', async () => {
    const { base, browser, line, phone } = await shelf();
    line.hold('getPlainMedia');
    phone.setRemote(true);
    await phone.sync();
    expect(line.asked.filter((x) => x.startsWith('getPlainStory'))).toEqual(['getPlainStory s_new', 'getPlainStory s_mid', 'getPlainStory s_old']);
    expect(cards(phone)).toEqual(everything);
    phone.setRemote(false);
    line.release('getPlainMedia');
    await vi.waitFor(async () => expect(await browser.backend.mediaIds('s_new')).toEqual([picture(5).id]));
    // The page was closed there. The next one goes on.
    const next = await newDevice(base, browser);
    await vi.waitFor(async () => { for (const id of ['s_new', 's_mid', 's_old']) expect(await browser.backend.mediaIds(id)).toHaveLength(2); });
    await vi.waitFor(() => expect(next.coverUrl('s_old', picture(1).id)).toMatch(/^blob:/));
  });

  it('brings every cover before other images, also of stories that arrive meanwhile', async () => {
    const { line, phone } = await shelf();
    line.hold('getPlainMedia s_new');
    phone.setRemote(true);
    await phone.sync();
    line.release('getPlainMedia s_new');
    const images = () => line.asked.filter((x) => x.startsWith('getPlainMedia')).map((x) => x.split(' ')[1]);
    await vi.waitFor(() => expect(images()).toHaveLength(6));
    expect(images()).toEqual(['s_new', 's_mid', 's_old', 's_new', 's_mid', 's_old']);
  });

  it('does not draw the list again for every story that arrives', async () => {
    // Drawing hundreds of cards takes a phone longer than fetching one story.
    const { base } = await startTestApp();
    const line = remoteClient(base);
    await Promise.all(Array.from({ length: 20 }, (_, i) => line.putPlainStory(`s_${i}`, { ...createSampleStory(false), id: `s_${i}` })));
    const phone = createLocalStoryController({ ...newBrowser(), remote: line, saveDelayMs: 1 });
    await phone.start();
    const drawn = new Set<unknown>();
    phone.subscribe(() => { drawn.add(phone.getSnapshot().stories); });
    phone.setRemote(true);
    await phone.sync();
    expect(cards(phone).filter(([, stored]) => stored === 'both')).toHaveLength(20);
    expect(drawn.size).toBeLessThan(10);
  });

  it('tells a server without stories from one that does not answer', async () => {
    const { base } = await startTestApp();
    let down = true;
    const line = remoteClient(base);
    const phone = await newDevice(base, { remote: { ...line, listPlainStories: async () => (down ? { ok: false, status: 0, message: 'down' } : line.listPlainStories()) } });
    expect(phone.getSnapshot()).toMatchObject({ listed: false, unreachable: true });
    down = false;
    await phone.sync();
    expect(phone.getSnapshot()).toMatchObject({ listed: true, unreachable: false, stories: [] });
  });

  it('can copy, move or delete a story it only knows by name', async () => {
    const { base, line, phone } = await shelf();
    line.hold('getPlainStory s_new');
    phone.setRemote(true);
    await vi.waitFor(() => expect(phone.getSnapshot().stories).toHaveLength(3));
    const copy = await phone.duplicate('s_mid');
    const read = await phone.readForMigration(copy.ok ? copy.value : '');
    expect(read.ok && read.value.media.map((m) => m.id).sort()).toEqual([picture(3).id, picture(4).id]);
    await phone.remove('s_old');
    line.release('getPlainStory s_new');
    await phone.sync();
    expect((await remoteClient(base).getPlainStory('s_old')).ok).toBe(false);
    expect(phone.getSnapshot().stories.map((s) => s.id).sort()).toEqual([copy.ok && copy.value, 's_mid', 's_new'].sort());
  });
});

describe('what a card says about the server', () => {
  it('calls a story sent only when the server has this version of it', async () => {
    const { base } = await startTestApp();
    let down = true;
    const line = remoteClient(base);
    const c = await newDevice(base, { remote: { ...line, putPlainStory: async (...args) => (down ? { ok: false, status: 0, message: 'down' } : line.putPlainStory(...args)) } });
    await c.create({ ...createSampleStory(false), id: 's_a' }, [], true);
    expect(cards(c)).toEqual([['s_a', 'device', true]]);
    down = false;
    await c.sync();
    expect(cards(c)).toEqual([['s_a', 'both', false]]);
    down = true;
    await say(c, 't1');
    expect(cards(c)).toEqual([['s_a', 'both', true]]);
    down = false;
    await c.sync();
    expect(cards(c)).toEqual([['s_a', 'both', false]]);
  });

  it('sends the turns even if an image cannot be sent, says so, and tries the image again', async () => {
    const { base } = await startTestApp();
    let refuse = true;
    const line = remoteClient(base), browser = newBrowser(), pic = picture(1);
    const remote: PlainStoryRemote = { ...line, putPlainMedia: async (...args) => !refuse && line.putPlainMedia(...args) };
    const c = await newDevice(base, { ...browser, remote });
    await c.create({ ...createSampleStory(false), id: 's_a', turns: [turn('start')], cover: pic.id }, [pic], true);
    await say(c, 't1');
    expect([await storedTurns(base, 's_a'), cards(c)]).toEqual([['start', 't1'], [['s_a', 'both', true]]]);
    refuse = false;
    const next = await newDevice(base, { ...browser, remote });
    await vi.waitFor(() => expect(cards(next)).toEqual([['s_a', 'both', false]]));
    expect(await line.missingPlainMedia('s_a', [pic.id])).toEqual({ ok: true, missing: [] });
  });
});

describe('a story deleted without a connection', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('comes back if it was played elsewhere afterwards, and only then', async () => {
    const { base } = await startTestApp();
    const pc = await newDevice(base);
    for (const id of ['s_played', 's_left', 's_ahead']) await pc.create({ ...createSampleStory(false), id, turns: [turn('start')] }, [], false);
    // Saved by a device whose clock runs an hour ahead, and known to the phone.
    await pc.open('s_ahead');
    pc.update(pc.getSnapshot().open!.epoch, { ...story(pc), premise: 'Later.', updatedAt: Date.now() + 3_600_000 });
    await pc.flush();
    await pc.sync();
    // The phone goes through src/api.ts, as the app does.
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set('origin', base);
      return real(url.startsWith('/') ? base + url : url, { ...init, headers });
    });
    const phone = await newDevice(base, { remote: undefined });
    phone.setRemote(false);
    for (const { id } of phone.getSnapshot().stories) await phone.remove(id);
    await pc.open('s_played');
    await say(pc, 'pc1');

    phone.setRemote(true);
    await phone.sync();
    await pc.sync();
    for (const c of [phone, pc]) expect(c.getSnapshot().stories.map((s) => [s.id, s.turns])).toEqual([['s_played', 2]]);
    // With a connection there is nothing to wait for: it goes, whatever was played.
    await say(pc, 'pc2');
    await phone.remove('s_played');
    await pc.close();
    await pc.sync();
    expect(pc.getSnapshot().stories).toEqual([]);
  });
});

describe('adding a story whose id is taken', () => {
  // A story keeps its id when its password is removed. If that is done twice, the first copy may have been played since.
  const first = () => ({ ...createSampleStory(false), id: 's_open', turns: [turn('start')] });
  const second = (s: Story) => ({ ...s, turns: [...s.turns, turn('sealed1')] });

  it('never replaces the one that is there, on this device or only on the server', async () => {
    const { base } = await startTestApp();
    const pc = await newDevice(base);
    const sealed = first();
    await pc.create(sealed, [], true);
    await say(pc, 'pc1');
    const phone = createLocalStoryController({ ...newBrowser(), remote: remoteClient(base), saveDelayMs: 1 });
    phone.setRemote(true);
    for (const c of [pc, phone]) {
      const added = await c.create(second(sealed), [], false);
      const id = added.ok ? added.value : '';
      expect(id).not.toBe('s_open');
      expect(await storedTurns(base, id)).toEqual(['start', 'sealed1']);
    }
    await pc.sync();
    expect([await storedTurns(base, 's_open'), turnIds(pc)]).toEqual([['start', 'pc1'], ['start', 'pc1']]);
  });

  it('keeps both when it was added without a connection', async () => {
    const { base } = await startTestApp();
    const phone = await newDevice(base);
    phone.setRemote(false);
    const sealed = first();
    await phone.create(second(sealed), [], true);
    const pc = await newDevice(base);
    await pc.create(sealed, [], true);
    await say(pc, 'pc1');
    await save(phone, add('phone1'));
    phone.setRemote(true);
    await phone.sync();
    expect([await storedTurns(base, 's_open'), turnIds(phone), newer(phone)]).toEqual([['start', 'pc1'], ['start', 'sealed1', 'phone1'], true]);
    expect((await phone.reloadOpen()).ok).toBe(true);
    expect(runs(phone).map(([, last]) => last)).toEqual(['pc1 happens.', 'phone1 happens.']);
  });

  it('adds nothing when it is the same story, and goes on after an answer that got lost', async () => {
    const { base } = await startTestApp();
    let lost = true;
    const line = remoteClient(base);
    const pc = await newDevice(base, { remote: { ...line, putPlainStory: async (...args) => { const r = await line.putPlainStory(...args); return lost ? { ok: false, status: 0, message: 'timeout' } : r; } } });
    const story = first();
    expect(await pc.create(story, [], false)).toEqual({ ok: true, value: 's_open' });
    lost = false;
    await pc.open('s_open');
    await say(pc, 'pc1');
    expect([await storedTurns(base, 's_open'), newer(pc)]).toEqual([['start', 'pc1'], false]);
    await pc.create({ ...story, id: 's_twice' }, [], false);
    expect(await pc.create({ ...story, id: 's_twice' }, [], false)).toEqual({ ok: true, value: 's_twice' });
    expect(pc.getSnapshot().stories).toHaveLength(2);
  });

  it('completes the images of a copy that is already there, because the original is deleted next', async () => {
    const { base } = await startTestApp();
    const line = remoteClient(base), pic = picture(1), same = { ...first(), cover: pic.id };
    // The first device sent the text, but not the image.
    const pc = await newDevice(base, { remote: { ...line, putPlainMedia: async () => false } });
    await pc.create(same, [pic], false);
    const browser = newBrowser(), phone = await newDevice(base, browser);
    expect(await browser.backend.mediaIds('s_open')).toEqual([]);
    expect(await phone.create(same, [pic], false)).toEqual({ ok: true, value: 's_open' });
    expect(await browser.backend.mediaIds('s_open')).toEqual([pic.id]);
    await vi.waitFor(async () => expect(await line.missingPlainMedia('s_open', [pic.id])).toEqual({ ok: true, missing: [] }));
  });
});

describe('before deleting a story because this device has it', () => {
  it('notices turns played elsewhere, and refuses when the server cannot tell', async () => {
    const { base } = await startTestApp();
    const pc = await newDevice(base);
    const story = createSampleStory();
    expect((await pc.create(story, [], false)).ok).toBe(true);
    const first = await pc.confirmSynced(story.id);
    expect(first.ok).toBe(true);

    const phone = await newDevice(base);
    await phone.open(story.id);
    const open = phone.getSnapshot().open!;
    phone.update(open.epoch, { ...open.story, title: 'Played on the phone', updatedAt: Date.now() + 1000 });
    expect((await phone.confirmSynced(story.id)).ok).toBe(true);
    // The computer catches up first, so its date changes and nothing is decided on the old copy.
    const second = await pc.confirmSynced(story.id);
    expect(second.ok && first.ok && second.value > first.value).toBe(true);
    expect(pc.getSnapshot().stories[0]!.title).toBe('Played on the phone');

    pc.setRemote(false);
    expect(await pc.confirmSynced(story.id)).toMatchObject({ ok: false });
    const alone = { ...createSampleStory(), id: 's_alone' };
    await pc.create(alone, [], false);
    expect((await pc.confirmSynced('s_alone')).ok).toBe(true);
  });
});

describe('pages left open across an update', () => {
  it('cannot read a stored story, so they cannot save it back without its playthroughs', async () => {
    const { base } = await startTestApp({ requireCurrentClient: true });
    const old = remoteClient(base);
    const story = createSampleStory();
    expect((await old.putPlainStory(story.id, story)).ok).toBe(true);
    expect(await old.getPlainStory(story.id)).toMatchObject({ ok: false, status: 426 });
    expect((await old.listPlainStories()).ok).toBe(true);
    const now = await fetch(`${base}/api/plain-stories/${story.id}`, { headers: { origin: base, [CLIENT_HEADER]: CLIENT_FORMAT } });
    expect(now.status).toBe(200);
    // One that already had the story open knows the right date, but not the playthroughs added since.
    const runs = await addOpenPlaythrough(story, freshStart(story).story);
    expect((await old.putPlainStory(story.id, runs, false, story.updatedAt)).ok).toBe(true);
    expect(await old.putPlainStory(story.id, { ...story, updatedAt: runs.updatedAt + 1 }, false, runs.updatedAt)).toMatchObject({ ok: false, status: 409 });
    expect((await old.putPlainStory(story.id, { ...runs, updatedAt: runs.updatedAt + 1 }, false, runs.updatedAt)).ok).toBe(true);
    const sealed = await fetch(`${base}/api/library/${story.id}`, { headers: { origin: base } });
    expect(sealed.status).toBe(426);
  });
});

describe('passwordless server hosting & multi-device plain sync (v0.8.0)', () => {
  it('allows remote LAN/Tailscale hosting without a passphrase when SILLYNEXUS_NO_AUTH=on, and lets users clear an existing passphrase', async () => {
    const env = (v: Record<string, string>) => (n: string) => v[n];
    // Without SILLYNEXUS_NO_AUTH, remote config without passphrase still fails closed
    expect(() => resolveConfig(env({ SILLYNEXUS_LAN: 'on' }))).toThrow(/requires SILLYNEXUS_PASSPHRASE/);
    // With SILLYNEXUS_NO_AUTH=on, LAN & Tailscale start cleanly with no login password
    const cfg = resolveConfig(env({ SILLYNEXUS_LAN: 'on', SILLYNEXUS_TAILSCALE_HOST: 'pc.tail.ts.net', SILLYNEXUS_NO_AUTH: 'on' }));
    expect(cfg).toMatchObject({ lanPort: 5443, tailscaleHost: 'pc.tail.ts.net', passphrase: undefined, noAuth: true, remote: true });

    // RemoteControl accepts noAuth: true for LAN and supports clearing an existing passphrase
    const saved: Record<string, string | undefined> = {};
    const d: RemoteDeps = {
      appPort: 5173, bindHost: '127.0.0.1', manualHosts: [], running: { lanPort: 5443, tailscaleHost: null },
      passphraseSet: true, noAuth: false, launcher: false, lanCertAddresses: ['192.168.1.20'], lanFingerprint: null,
      tailscale: null, persist: async (n, v) => { saved[n] = v; }, envOverrides: [], restart: () => {}, addresses: () => ['192.168.1.20'],
    };
    const rc = createRemoteControl(d);
    const cleared = await rc.apply({ lan: true, clearPassphrase: true, noAuth: true });
    expect(cleared).toEqual({ ok: true, restarting: false, tailscaleUrl: null });
    expect(saved.SILLYNEXUS_PASSPHRASE).toBeUndefined();
    expect(saved.SILLYNEXUS_NO_AUTH).toBe('on');
    expect(saved.SILLYNEXUS_LAN).toBe('on');
  });

  it('syncs passwordless stories and their artwork across two independent devices via /api/plain-stories and respects deletions', async () => {
    const { base } = await startTestApp({ noAuth: true });
    const remote = remoteClient(base);
    const mediaId = 'a'.repeat(32);

    // Device A creates a passwordless story with cover artwork
    const devA = createLocalStoryController({ backend: createMemoryLocalStoryBackend(), remote, saveDelayMs: 10 });
    devA.setRemote(true);
    await devA.start();
    const story = { ...createSampleStory(false), title: 'Harbor Dawn', cover: mediaId, updatedAt: Date.now() };
    // This portrait was lost on the device. The story and its other artwork must still reach the server.
    story.cast[0]!.portrait = 'd'.repeat(32);
    const created = await devA.create(story, [{ id: mediaId, type: 'image/png', bytes: new Uint8Array(TINY_PNG) }], false);
    expect(created.ok).toBe(true);
    expect(devA.getSnapshot().stories[0]).toMatchObject({ title: 'Harbor Dawn', stored: 'both' });

    // Device B (fresh browser) starts and syncs -> pulls the story AND its cover image automatically
    const devB = createLocalStoryController({ backend: createMemoryLocalStoryBackend(), remote, saveDelayMs: 10 });
    devB.setRemote(true);
    await devB.start();
    await devB.sync();
    expect(devB.getSnapshot().stories).toHaveLength(1);
    expect(devB.getSnapshot().stories[0]).toMatchObject({ id: story.id, title: 'Harbor Dawn', stored: 'both' });
    const openedB = await devB.open(story.id);
    expect(openedB.ok).toBe(true);
    expect(devB.getSnapshot().open?.story.title).toBe('Harbor Dawn');
    expect(await devB.readForMigration(story.id)).toMatchObject({ ok: false });
    expect(await devB.exportReadable(story.id)).toMatchObject({ ok: true });
    const migB = await devB.readForMigration(story.id, true);
    expect(migB.ok && migB.value.media.length).toBe(1);
    expect(migB.ok && migB.value.media[0]?.id).toBe(mediaId);
    await devB.close();

    // Device B deletes the story -> tombstone propagates to Device A on next sync
    await devB.remove(story.id);
    await devA.sync();
    expect(devA.getSnapshot().stories).toHaveLength(0);
  });

  it('migrates an encrypted vault story with its artwork to passwordless synced storage via exportForMigration', async () => {
    const { base } = await startTestApp();
    const remote = remoteClient(base);
    const mediaId = 'b'.repeat(32);

    const vault = createVaultController({ store: createVaultStore(createMemoryBackend()) });
    await vault.start();
    const s = { ...createSampleStory(false), title: 'Locked Citadel', cover: mediaId };
    const created = await vault.create({
      story: s,
      media: [{ id: mediaId, type: 'image/png', bytes: new Uint8Array(TINY_PNG) }],
      password: 'vault-migration-password-2026',
      recovery: false,
      open: false,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const exported = await vault.exportForMigration(created.value.id, 'vault-migration-password-2026');
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.value.story.title).toBe('Locked Citadel');
    expect(exported.value.media).toHaveLength(1);
    expect(exported.value.media[0]?.id).toBe(exported.value.story.cover);
    expect(Buffer.from(exported.value.media[0]!.bytes)).toEqual(TINY_PNG);

    const plain = createLocalStoryController({ backend: createMemoryLocalStoryBackend(), remote });
    plain.setRemote(true);
    await plain.start();
    const moved = await plain.create(exported.value.story, exported.value.media, false);
    expect(moved.ok).toBe(true);
    await vault.remove(created.value.id);
    expect(vault.getSnapshot().library).toHaveLength(0);
    expect(plain.getSnapshot().stories[0]).toMatchObject({ title: 'Locked Citadel', stored: 'both' });
  });

  it('defaults protection mode to passwordless unless encryptByDefault or unlocked Master Vault is active, and detects local model endpoints', () => {
    expect(initialProtectionMode(false, false)).toBe('local');
    expect(initialProtectionMode(false, true)).toBe('password');
    expect(initialProtectionMode(true, false)).toBe('master');

    expect(isLocalModelEndpoint('http://localhost:11434/v1')).toBe(true);
    expect(isLocalModelEndpoint('http://127.0.0.1:1234/v1')).toBe(true);
    expect(isLocalModelEndpoint('https://192.168.1.50:8080/v1')).toBe(true);
    expect(isLocalModelEndpoint('https://ollama.local/v1')).toBe(true);
    expect(isLocalModelEndpoint('https://api.nano-gpt.com/api/v1')).toBe(false);
    expect(isLocalModelEndpoint('https://openrouter.ai/api/v1')).toBe(false);
  });

  it('stores and serves passwordless characters and sprites via /api/plain-characters', async () => {
    const { base } = await startTestApp();
    const mid = 'c'.repeat(32);
    const putImg = await fetch(`${base}/api/plain-characters/media/${mid}`, {
      method: 'PUT',
      headers: { origin: base, 'content-type': 'image/png' },
      body: TINY_PNG,
    });
    expect(putImg.status).toBe(200);
    const putData = await fetch(`${base}/api/plain-characters`, {
      method: 'PUT',
      headers: { origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ characters: [{ id: 'ch_1', name: 'Rowan' }], mediaIndex: [{ id: mid, type: 'image/png' }], updatedAt: 12345 }),
    });
    expect(putData.status).toBe(200);
    const got = await (await fetch(`${base}/api/plain-characters`, { headers: { origin: base } })).json() as { ok: boolean; data: { characters: Array<{ name: string }>; updatedAt: number } };
    expect(got.ok).toBe(true);
    expect(got.data.characters[0]?.name).toBe('Rowan');
    const imgRes = await fetch(`${base}/api/plain-characters/media/${mid}`, { headers: { origin: base } });
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/png');

    // Malformed plain-characters payload without mediaIndex array is rejected with 400 instead of wiping sprites
    const badPut = await fetch(`${base}/api/plain-characters`, {
      method: 'PUT',
      headers: { origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ characters: [], updatedAt: 99999 }),
    });
    expect(badPut.status).toBe(400);
  });

  it('covers Astra Max regression fixes: custom function receipt persistence, distinct reason dedup, NPC rename row match, dice=off guard, Architect storeId remap & codex merge, tombstone 409, and remote admin auth separation', async () => {
    // 1. Custom function receipts survive hydrateStory reload & distinct `reason` params do not collide
    const m = defaultMechanics();
    m.settings.enabled = true;
    m.settings.functions = true;
    m.settings.dice = 'dm';
    m.sheets.push({
      id: 'sh_npc1', name: 'Elena', aliases: [], kind: 'npc', castId: null, status: 'active',
      stats: [], items: [], abilities: [], conditions: [], notes: '', rev: 1, createdBy: 'player', createdAt: 1, updatedAt: 1,
    });
    m.customStores = [
      { id: 'cs_notes', name: 'Clues', kind: 'text', description: 'Clues', includeInContext: true, text: '', rev: 1 },
      {
        id: 'cs_rel', name: 'Relationships', kind: 'character_table', description: 'Affinity', includeInContext: true,
        columns: [{ name: 'Name', type: 'text' }, { name: 'Affinity', type: 'gauge', min: -100, max: 100 }],
        keyColumn: 'Name', rows: [], rev: 1,
      },
    ];
    m.customFunctions = [
      {
        id: 'cf_note', name: 'record_clue', description: 'Record clue', enabled: true,
        parameters: [{ name: 'reason', type: 'string', description: 'Reason', required: true }],
        actions: [{ kind: 'text_append', storeId: 'cs_notes', value: '- {{reason}}' }],
      },
      {
        id: 'cf_rel', name: 'bump_affinity', description: 'Bump affinity', enabled: true,
        parameters: [{ name: 'who', type: 'string', description: 'Who', required: true }, { name: 'delta', type: 'integer', description: 'Delta', required: true }],
        actions: [{ kind: 'char_table_add', storeId: 'cs_rel', sheet: '{{who}}', field: 'Affinity', value: '{{delta}}' }],
      },
      {
        id: 'cf_roll', name: 'stealth_roll', description: 'Stealth', enabled: true,
        parameters: [],
        actions: [{ kind: 'roll_dice', note: 'Stealth', value: '1d20', target: '10' }],
      },
    ];
    const exec1 = executeCalls(m, [
      { id: 'c1', type: 'function', function: { name: 'record_clue', arguments: JSON.stringify({ reason: 'Found brass key' }) } },
      { id: 'c2', type: 'function', function: { name: 'record_clue', arguments: JSON.stringify({ reason: 'Saw hooded figure' }) } },
    ], { round: 1, settings: m.settings, receipts: [], cast: [] });
    expect(exec1.receipts[0]?.ok).toBe(true);
    expect(exec1.receipts[1]?.ok).toBe(true); // Distinct `reason` is NOT deduplicated!
    expect(exec1.mechanics.customStores?.[0]?.text).toContain('Found brass key');
    expect(exec1.mechanics.customStores?.[0]?.text).toContain('Saw hooded figure');

    const s = createSampleStory(true);
    s.mechanics = exec1.mechanics;
    s.turns.push({
      id: 't_custom1', kind: 'action', source: 'api', input: 'Search desk', narration: 'You find a brass key.',
      reasoning: null, toolEvents: [], exchange: [], rounds: [], usage: null, model: null,
      createdAt: 1, snapshot: null, prefixHash: null, firstDiff: null, receipts: exec1.receipts,
    });
    const reopened = hydrateStory(JSON.parse(JSON.stringify(s)))!;
    const lastTurn = reopened.turns[reopened.turns.length - 1];
    expect(lastTurn?.receipts).toHaveLength(2);
    expect(lastTurn?.receipts?.[0]?.tool).toBe('record_clue');
    expect(lastTurn?.receipts?.[0]?.changes?.[0]?.sheetId).toBe('cs_notes');

    // 2. Character table row updates cleanly by sheetId even after NPC rename
    executeCustomFunction(exec1.mechanics, m.customFunctions![1]!, { who: 'Elena', delta: 5 }, { now: 2 });
    exec1.mechanics.sheets[0]!.name = 'Lady Elena';
    executeCustomFunction(exec1.mechanics, m.customFunctions![1]!, { who: 'Lady Elena', delta: 2 }, { now: 3 });
    expect(exec1.mechanics.customStores?.[1]?.rows).toHaveLength(1);
    expect(exec1.mechanics.customStores?.[1]?.rows?.[0]?.cells.Affinity).toBe(7);
    expect(exec1.mechanics.customStores?.[1]?.rows?.[0]?.cells.Name).toBe('Lady Elena');

    // 3. dice === 'off' withholds and rejects roll-bearing custom functions
    expect(customToolSchemas(m.customFunctions, { allowDice: false }).some((t) => t.function.name === 'stealth_roll')).toBe(false);
    const mNoDice = structuredClone(exec1.mechanics);
    mNoDice.settings.dice = 'off';
    expect(() => executeCustomFunction(mNoDice, m.customFunctions![2]!, {}, { now: 4 })).toThrow(/disabled/i);

    // 4. Architect applyDraftBatchEdits remaps storeId aliases, accepts top-level core fields & JSON-Schema parameters, and preserves codex keywords/pinned
    const baseDraft = {
      title: 'Test', premise: 'Premise', narratorPrompt: '', scenery: 'harbor' as const, time: 'dusk' as const,
      playStyle: DEFAULT_PLAY_STYLE, mechanicsPack: 'none' as const,
      cast: [{ name: 'Hero', role: 'Lead', appearance: '', personality: '', notes: '', isPlayer: true, hue: 100 }],
      codex: [{ title: 'Relic', category: 'item' as const, description: 'Old relic', content: 'v1', pinned: true, keywords: ['relic', 'shard'] }],
      openings: [{ title: 'Opening 1', narration: 'Start.' }],
      artPrompts: { cover: '', backgrounds: [], foregrounds: [] },
    };
    const edited = applyDraftBatchEdits(baseDraft, {
      title: 'Lantern of Ash',
      codex: [{ title: 'Relic', content: 'v2 updated' }],
      customMechanics: {
        customStores: [{ id: 'clues', name: 'Clues', kind: 'text', text: '' }],
        customFunctions: [{
          name: 'add_clue', description: 'Add clue',
          parameters: { type: 'object', required: ['txt'], properties: { txt: { type: 'string', description: 'Clue text' } } },
          actions: [{ kind: 'text_append', storeId: 'clues', value: '{{txt}}' }],
        }],
      },
    });
    expect(edited.next.title).toBe('Lantern of Ash');
    expect(edited.next.codex[0]?.pinned).toBe(true);
    expect(edited.next.codex[0]?.keywords).toEqual(['relic', 'shard']);
    const storeId = edited.next.customMechanics?.customStores?.[0]?.id;
    expect(storeId).toMatch(/^cs_/);
    expect(edited.next.customMechanics?.customFunctions?.[0]?.parameters).toEqual([
      { name: 'txt', type: 'string', description: 'Clue text', required: true },
    ]);
    expect(edited.next.customMechanics?.customFunctions?.[0]?.actions[0]?.storeId).toBe(storeId);

    // 5. Server remote refuses clearPassphrase when noAuth:false on exposed host, and proxied noAuth request cannot administer /api/remote
    const saved: Record<string, string | undefined> = {};
    const rc = createRemoteControl({
      appPort: 5173, bindHost: '0.0.0.0', manualHosts: [], running: { lanPort: null, tailscaleHost: null },
      passphraseSet: true, noAuth: false, launcher: false, lanCertAddresses: [], lanFingerprint: null,
      tailscale: null, persist: async (n, v) => { saved[n] = v; }, envOverrides: [], restart: () => {}, addresses: () => ['192.168.1.20'],
    });
    expect(await rc.apply({ clearPassphrase: true, noAuth: false })).toMatchObject({ ok: false });

    const { base } = await startTestApp({ noAuth: true, remote: rc });
    const proxiedRemote = await fetch(`${base}/api/remote`, { headers: { origin: base, 'x-forwarded-for': '100.64.0.9' } });
    expect(proxiedRemote.status).toBe(403);

    // 6. Plain-story tombstone rejects older stale PUT with 409 instead of resurrecting deleted story
    const st = { ...createSampleStory(false), id: 's_tomb_test', updatedAt: 1000 };
    expect((await fetch(`${base}/api/plain-stories/s_tomb_test`, {
      method: 'PUT', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ story: st }),
    })).status).toBe(200);
    expect((await fetch(`${base}/api/plain-stories/s_tomb_test`, { method: 'DELETE', headers: { origin: base } })).status).toBe(200);
    const resurrect = await fetch(`${base}/api/plain-stories/s_tomb_test`, {
      method: 'PUT', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ story: st }),
    });
    expect(resurrect.status).toBe(409);
  });
});
