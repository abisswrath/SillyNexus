// Random play on two tabs and a phone against the real server, over a slow and unreliable network. Whatever the order,
// every turn that a page accepted must still exist once everything has synced. To search for longer: SN_SYNC_WORLDS=1000.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { createLocalStoryController, createMemoryLocalStoryBackend } from '../src/core/localStories.ts';
import type { LocalStoryBackend, PlainStoryRemote } from '../src/core/localStories.ts';
import { addOpenPlaythrough, freshStart, openPlaythrough } from '../src/core/playthroughs.ts';
import { hydrateStory } from '../src/core/storage.ts';
import type { Story, Turn } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';

const WORLDS = Number(process.env.SN_SYNC_WORLDS ?? 24), FIRST = Number(process.env.SN_SYNC_SEED ?? 1);
const IDS = ['s_main', 's_side', 's_other'];
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Real devices do not save in the same millisecond. Three simulated ones in one process do.
const clock = Date.now;
let last = 0;
beforeAll(() => { Date.now = () => (last = Math.max(last + 1, clock())); });
afterAll(() => { Date.now = clock; });

/** The same numbers for the same seed. Real timers still decide how the pages interleave. */
function dice(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const said = (id: string) => `${id} happens.`;
const turn = (id: string): Turn => ({
  id, kind: 'action', source: 'api', input: `Say ${id}`, narration: said(id), reasoning: null, toolEvents: [], exchange: [], rounds: [], usage: null, model: null,
  createdAt: 1, snapshot: null, prefixHash: null, firstDiff: null,
});

async function world(seed: number): Promise<string | null> {
  const r = dice(seed), log: string[] = [];
  const dir = await mkdtemp(join(tmpdir(), 'sn-world-'));
  const app = createApp({ dataDir: dir });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const origin = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  let calm = true;
  const call = async (path = '', init: RequestInit = {}) => {
    if (!calm) { await sleep(r() * 12); if (r() < 0.06) return { ok: false, status: 0 }; }
    const res = await fetch(`${origin}/api/plain-stories${path}`, { ...init, headers: { origin, 'content-type': 'application/json' } });
    const body = await res.json() as object;
    // The server did its part, but the answer never arrives.
    if (!calm) { await sleep(r() * 12); if (r() < 0.03) return { ok: false, status: 0 }; }
    return { ok: res.ok, status: res.status, ...body };
  };
  const remote = {
    listPlainStories: () => call(),
    getPlainStory: (id: string) => call(`/${id}`),
    putPlainStory: (id: string, story: unknown, force = false, base?: number) => call(`/${id}`, { method: 'PUT', body: JSON.stringify({ story, base, ...(force ? { force } : {}) }) }),
    deletePlainStory: (id: string) => call(`/${id}`, { method: 'DELETE' }),
    missingPlainMedia: async () => ({ ok: true, missing: [] }), putPlainMedia: async () => true, getPlainMedia: async () => null,
  } as unknown as PlainStoryRemote;

  const browser = () => {
    const notes = new Map<string, string>(), b = createMemoryLocalStoryBackend();
    const late = <A extends unknown[], R>(f: (...args: A) => Promise<R>) => async (...args: A) => { await sleep(r() * 3); const result = await f(...args); await sleep(r() * 2); return result; };
    const backend: LocalStoryBackend = { ...b, list: late(b.list), getStory: late(b.getStory), rev: late(b.rev), putStory: late(b.putStory) };
    const storage = { getItem: (k: string) => notes.get(k) ?? null, setItem: (k: string, v: string) => { notes.set(k, v); }, removeItem: (k: string) => { notes.delete(k); } };
    return (name: string) => ({ name, c: createLocalStoryController({ backend, storage, remote, saveDelayMs: 6 }), writing: false, edits: 0, online: true });
  };
  const computer = browser(), phone = browser();
  const pages = [computer('tab1'), computer('tab2'), phone('phone')];
  type Page = (typeof pages)[number];
  for (const p of pages) { p.c.holdWhile(() => p.writing); await p.c.start(); p.c.setRemote(true); }
  for (const id of IDS) await pages[0]!.c.create({ ...createSampleStory(false), id, title: id, turns: [turn(`start_${id}`)] }, [], false);
  for (const p of pages) { await p.c.sync(); await p.c.open('s_main'); }

  const accepted = new Set<string>();
  let n = 0;
  const change = (p: Page, at: number, story: Story, text?: string) => {
    const ok = p.c.update(at, { ...story, updatedAt: Date.now() }).ok;
    if (ok) p.edits++;
    if (ok && text) accepted.add(text);
    log.push(`${p.name} ${ok ? 'has' : 'refuses'} ${text ?? 'a change'}`);
  };
  const act = async (p: Page) => {
    const { c } = p, now = () => c.getSnapshot().open, x = r(), o = now();
    if (!o) { const id = IDS[Math.floor(r() * 2) * Math.ceil(r() * 2)]!; await c.open(id); log.push(`${p.name} opens ${id}`); return; }
    const id = `${p.name}_${++n}`, tail = o.story.turns.at(-1);
    if (x < 0.22) {
      change(p, o.epoch, { ...o.story, turns: [...o.story.turns, turn(id)] }, said(id));
      if (r() < 0.6) await c.flush();
    } else if (x < 0.42) {
      // A reply is made from the story as it was, and applied like the app does.
      const edits = p.edits;
      p.writing = true;
      await sleep(r() * 30);
      if (now()?.epoch === o.epoch && (now()!.story === o.story || p.edits === edits)) change(p, o.epoch, { ...o.story, turns: [...o.story.turns, turn(id)] }, said(id));
      p.writing = false;
    } else if (x < 0.48) {
      for (let k = 0; k < 2 && now(); k++) { change(p, now()!.epoch, { ...now()!.story, premise: `${id} ${k}` }); void c.flush(); await sleep(r() * 8); }
    } else if (x < 0.55) {
      if (tail) change(p, o.epoch, { ...o.story, turns: [...o.story.turns.slice(0, -1), { ...tail, swipes: [...(tail.swipes ?? []), { ...tail, narration: said(id) }] as Turn['swipes'] }] }, said(id));
    } else if (x < 0.72) {
      const syncing = c.sync();
      if (r() < 0.5) await syncing;
    } else if (x < 0.82) {
      if (!o.newer) return;
      const reloading = c.reloadOpen().then((done) => { log.push(`${p.name} reloads: ${done.ok ? 'done' : done.message}`); });
      if (r() < 0.5) await reloading;
    } else if (x < 0.88) {
      log.push(`${p.name} leaves: ${(await c.close()).ok}`);
    } else if (x < 0.93) {
      p.online = !p.online;
      c.setRemote(p.online);
      log.push(`${p.name} ${p.online ? 'online' : 'offline'}`);
    } else if (!o.newer) {
      const others = o.story.playthroughs ?? [];
      const next = others.length && r() < 0.6 ? await openPlaythrough(o.story, others[Math.floor(r() * others.length)]!.id) : await addOpenPlaythrough(o.story, freshStart(o.story).story);
      if (now()?.epoch === o.epoch && now()!.story === o.story) { change(p, o.epoch, next); await c.flush(); }
    }
  };

  calm = false;
  let playing = true;
  // Any window can get the focus at any moment, also during a reply or a slow reload.
  const focus = pages.map(async (p) => { while (playing) { await sleep(4 + r() * 30); if (r() < 0.6) void p.c.sync(); } });
  await Promise.all(pages.map(async (p) => { for (let i = 0; i < 22; i++) { await act(p); await sleep(r() * 10); } }));
  playing = false;
  await Promise.all(focus);

  calm = true;
  for (const p of pages) p.c.setRemote(true);
  const restless: string[] = [];
  for (const id of IDS) {
    let quiet = false;
    for (let k = 0; k < 20 && !quiet; k++) {
      for (const { c } of pages) {
        await c.open(id);
        await c.flush();
        await c.sync();
        if (c.getSnapshot().open?.newer) { await c.reloadOpen(); await c.sync(); }
      }
      const listed = await call() as unknown as { stories: { id: string; updatedAt: number }[] };
      const at = listed.stories.find((s) => s.id === id)?.updatedAt;
      quiet = pages.every(({ c }) => { const o = c.getSnapshot().open; return o?.id === id && !o.newer && o.save.state === 'saved' && o.story.updatedAt === at; });
    }
    if (!quiet) restless.push(id);
  }

  const kept = new Set<string>();
  for (const { id } of (await call() as unknown as { stories: { id: string }[] }).stories) {
    const story = hydrateStory((await call(`/${id}`) as unknown as { story: unknown }).story)!;
    const runs = [story, ...await Promise.all((story.playthroughs ?? []).map((p) => openPlaythrough(story, p.id)))];
    for (const t of runs.flatMap((s) => s.turns)) for (const text of [t.narration, ...(t.swipes ?? []).map((s) => s.narration)]) kept.add(text);
  }
  app.closeAllConnections();
  app.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  const lost = [...accepted].filter((text) => !kept.has(text));
  return lost.length || restless.length ? [`World ${seed}. Lost: ${lost.join(' ') || 'nothing'}. Never settles: ${restless.join(' ') || 'none'}.`, ...log].join('\n') : null;
}

it('never loses a turn, whatever two tabs and a phone do at the same time', async () => {
  const seeds = Array.from({ length: WORLDS }, (_, i) => FIRST + i);
  for (let i = 0; i < seeds.length; i += 8) {
    const bad = (await Promise.all(seeds.slice(i, i + 8).map(world))).filter((w) => w !== null);
    expect(bad[0] ?? 'nothing lost').toBe('nothing lost');
  }
}, 30_000 + WORLDS * 2_000);
