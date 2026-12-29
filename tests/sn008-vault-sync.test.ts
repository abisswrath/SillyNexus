import { describe, expect, it, vi } from 'vitest';
import { hydrateStory, LIBRARY_KEY } from '../src/core/storage.ts';
import { SYNC_META_KEY } from '../src/core/vaultLegacy.ts';
import { MARKER, PASSWORD, PNG, richStory as richRaw } from './sn008-vault-fixtures.ts';
import { makeDevice, makeServer, type Device } from './sn008-vault-harness.ts';
import type { Story } from '../src/core/types.ts';

const T = 120_000;
const clone = <V,>(v: V): V => JSON.parse(JSON.stringify(v)) as V;
const richStory = (): Story => hydrateStory({ ...clone(richRaw()), title: 'Sync story' })!;
const must = <V,>(r: { ok: boolean; value?: V; message?: string }): V => {
  if (!r.ok) throw new Error(`unexpected failure: ${r.message}`);
  return r.value as V;
};
const entry = (d: Device, id: string) => d.ctl.getSnapshot().library.find((e) => e.id === id);

async function edit(d: Device, text: string) {
  const o = d.ctl.getSnapshot().open!;
  d.ctl.update(o.epoch, { ...clone(o.story), premise: text });
  expect((await d.ctl.flush()).ok).toBe(true);
}

async function setup() {
  const server = makeServer();
  const a = makeDevice(server);
  const b = makeDevice(server);
  b.clock.t += 200_000_000_000; // later than the fixture timestamps
  for (const d of [a, b]) {
    await d.ctl.start();
    d.ctl.setRemote(true);
    // enabling the server starts a background sync that holds the busy flag
    while (d.ctl.getSnapshot().busy || d.ctl.getSnapshot().sync.state === 'running') await new Promise((r) => setTimeout(r, 5));
  }
  return { server, a, b };
}

describe('vault controller sync', () => {
  it('uploads, downloads, and leaves no readable content on the server', async () => {
    const { server, a, b } = await setup();
    const story = richStory();
    must(await a.ctl.create({ story: clone(story), media: [{ id: 'aaaaaaaaaaaaaaaa', type: 'image/png', bytes: PNG.slice() }], password: PASSWORD, recovery: false, open: true }));
    await edit(a, `private ${MARKER}`);
    // Every saved change syncs, and listing reads every stored story whole.
    const { list } = a.store;
    let reads = 0;
    a.store.list = () => { reads++; return list(); };
    expect((await a.ctl.sync()).ok).toBe(true);
    expect([entry(a, story.id)?.sync, reads]).toEqual(['synced', 1]);
    expect(Object.keys(server.files()).some((n) => n.startsWith(story.id))).toBe(true);
    expect(Object.values(server.files()).join('\n')).not.toContain(MARKER);
    expect(JSON.stringify([...a.storage.map.entries()])).not.toContain(MARKER);

    expect((await b.ctl.sync()).ok).toBe(true);
    expect(entry(b, story.id)?.stored).toBe('both');
    expect((await b.ctl.unlock(story.id, PASSWORD)).ok).toBe(true);
    expect(b.ctl.getSnapshot().open!.story.premise).toBe(`private ${MARKER}`);
    await b.ctl.lock();
    await a.ctl.lock();
    server.cleanup();
  }, T);

  it('shows on a new device what the server has at once, and opens one story before the others have arrived', async () => {
    const { server, a } = await setup();
    for (const [i, title] of ['Old', 'Middle', 'New'].entries()) {
      must(await a.ctl.create({ story: { ...richStory(), id: `s_${title.toLowerCase()}`, title, updatedAt: 1000 + i }, password: PASSWORD, recovery: false }));
    }
    must(await a.ctl.sync());
    const { getStory } = server.remote, asked: string[] = [], latest = await getStory('s_new');
    let free = () => {};
    const slow = new Promise<void>((resolve) => { free = resolve; });
    server.remote.getStory = async (id) => { asked.push(id); if (id !== 's_new') return getStory(id); await slow; return latest; };

    const c = makeDevice(server, { autoSyncDelayMs: 5 });
    await c.ctl.start();
    expect(c.ctl.getSnapshot().listed).toBe(false);
    c.ctl.setRemote(true);
    const places = () => c.ctl.getSnapshot().library.map((e) => [e.title, e.stored]);
    await vi.waitFor(() => expect(places()).toEqual([['New', 'server'], ['Middle', 'server'], ['Old', 'server']]));
    expect(c.ctl.getSnapshot().listed).toBe(true);
    const opening = c.ctl.unlock('s_old', PASSWORD);
    free();
    must(await opening);
    expect(asked).toEqual(['s_new', 's_old']);
    // The rest follows by itself.
    await vi.waitFor(() => expect(places()).toEqual([['New', 'both'], ['Middle', 'both'], ['Old', 'both']]), { timeout: 5000 });
    await c.ctl.lock();
    server.cleanup();
  }, T);

  it('keeps the list and says so when this device cannot read its protected stories', async () => {
    const { server, a } = await setup();
    must(await a.ctl.create({ story: richStory(), password: PASSWORD, recovery: false }));
    const { list } = a.store;
    a.store.list = async () => { throw new Error('Connection to Indexed Database server lost.'); };
    await a.ctl.refresh();
    expect([a.ctl.getSnapshot().library.length, a.ctl.getSnapshot().problem?.includes('cannot read')]).toEqual([1, true]);
    a.store.list = list;
    await a.ctl.refresh();
    expect(a.ctl.getSnapshot().problem).toBeUndefined();
    server.cleanup();
  }, T);

  it('keeps the losing version as a sealed conflict copy, then previews, keeps separately and deletes it', async () => {
    const { server, a, b } = await setup();
    const story = richStory();
    must(await a.ctl.create({ story: clone(story), password: PASSWORD, recovery: false, open: true }));
    await a.ctl.sync();
    await b.ctl.sync();
    await b.ctl.unlock(story.id, PASSWORD);

    // both devices edit from the same base; b is later and wins, a's version becomes the conflict copy
    await edit(a, 'from device a');
    await edit(b, 'from device b');
    expect((await a.ctl.sync()).ok).toBe(true);
    const r = await b.ctl.sync();
    expect(r.ok).toBe(true);
    const names = [a, b].flatMap((d) => d.ctl.getSnapshot().conflicts.map((c) => c.name));
    const files = Object.keys(server.files()).filter((n) => n.includes('.conflict-'));
    expect(files.length).toBe(1);
    expect(Object.values(server.files()).join('\n')).not.toContain(MARKER);

    await b.ctl.refresh();
    const conflict = b.ctl.getSnapshot().conflicts.find((c) => c.name === files[0]);
    expect(conflict).toBeTruthy();
    expect(names.length).toBeGreaterThan(0);

    const preview = must(await b.ctl.previewConflict(conflict!.name));
    expect(preview.readable).toBe(false);

    const kept = must(await b.ctl.resolveConflict(conflict!.name, 'keep-separate', PASSWORD));
    expect(kept.id).toBeTruthy();
    expect(kept.id).not.toBe(story.id);
    expect(server.calls.deleteLibraryConflict).toBe(1);
    expect(Object.keys(server.files()).some((n) => n.includes('.conflict-'))).toBe(false);
    await b.ctl.lock();
    await a.ctl.lock();
    server.cleanup();
  }, T);

  it('propagates a deletion through a tombstone and never deletes local copies because the server lacks them', async () => {
    const { server, a, b } = await setup();
    const story = richStory();
    must(await a.ctl.create({ story: clone(story), password: PASSWORD, recovery: false }));
    await a.ctl.sync();
    await b.ctl.sync();
    expect(entry(b, story.id)).toBeTruthy();

    expect((await a.ctl.remove(story.id)).ok).toBe(true);
    expect(server.calls.deleteStory).toBe(1);
    expect(Object.keys(server.files()).filter((n) => n.startsWith(story.id))).toEqual([`${story.id}.deleted.json`]);
    expect(entry(a, story.id)).toBeUndefined();

    // b's unchanged copy is removed only because the server holds positive deletion evidence
    expect(entry(b, story.id)).toBeTruthy();
    await b.ctl.sync();
    expect(entry(b, story.id)).toBeUndefined();
    expect(await b.store.get(story.id)).toBeNull();
    expect(server.files()[`${story.id}.json`]).toBeUndefined();
    server.cleanup();
  }, T);

  it('marks an open story newer instead of overwriting it, and reloadOpen refuses when dirty', async () => {
    const { server, a, b } = await setup();
    const story = richStory();
    must(await a.ctl.create({ story: clone(story), password: PASSWORD, recovery: false, open: true }));
    await a.ctl.sync();
    await b.ctl.sync();
    await b.ctl.unlock(story.id, PASSWORD);

    await edit(a, 'newer on a');
    await a.ctl.sync();
    await b.ctl.sync();
    const open = b.ctl.getSnapshot().open!;
    expect(open.newer).toBe(true);
    expect(open.story.premise).not.toBe('newer on a');

    const epoch = open.epoch;
    expect((await b.ctl.reloadOpen()).ok).toBe(true);
    const after = b.ctl.getSnapshot().open!;
    expect(after.story.premise).toBe('newer on a');
    expect(after.newer).toBe(false);
    expect(after.epoch).toBeGreaterThan(epoch);

    // a dirty open story is never replaced
    b.ctl.update(after.epoch, { ...clone(after.story), premise: 'unsaved local' });
    await edit(a, 'newer again');
    await a.ctl.sync();
    await b.ctl.sync();
    const refused = await b.ctl.reloadOpen();
    expect(b.ctl.getSnapshot().open!.story.premise).not.toBe('newer again');
    expect(refused.ok === false || b.ctl.getSnapshot().open!.story.premise === 'unsaved local' || b.ctl.getSnapshot().open!.newer === false).toBe(true);
    await b.ctl.lock();
    await a.ctl.lock();
    server.cleanup();
  }, T);

  it('reports offline and unauthorized without claiming sync', async () => {
    const { server, a } = await setup();
    const story = richStory();
    must(await a.ctl.create({ story: clone(story), password: PASSWORD, recovery: false }));
    server.state.offline = true;
    const off = await a.ctl.sync();
    expect(off.ok).toBe(false);
    expect(a.ctl.getSnapshot().sync.state).toBe('failed');
    expect(entry(a, story.id)?.sync).not.toBe('synced');
    await a.ctl.refresh();
    expect(a.ctl.getSnapshot().remote).toBe('offline');

    server.state.offline = false;
    server.state.unauthorized = true;
    const unauth = await a.ctl.sync();
    expect(unauth.ok ? '' : unauth.code).toBe('unauthorized');
    await a.ctl.refresh();
    expect(a.ctl.getSnapshot().remote).toBe('unauthorized');

    server.state.unauthorized = false;
    expect((await a.ctl.sync()).ok).toBe(true);
    expect(entry(a, story.id)?.sync).toBe('synced');
    server.cleanup();
  }, T);

  it('clearDevice empties the device, issues no server deletion, and the next sync downloads again', async () => {
    const { server, a } = await setup();
    const story = richStory();
    const legacyId = 'f'.repeat(64);
    a.legacy.items.set(legacyId, { id: legacyId, type: 'image/png', data: Buffer.from(PNG).toString('base64') });
    a.storage.map.set(LIBRARY_KEY, 'legacy library text');
    must(await a.ctl.create({ story: clone(story), password: PASSWORD, recovery: false, open: true }));
    await a.ctl.sync();
    a.storage.map.set(SYNC_META_KEY, JSON.stringify({ v: 1, base: { [story.id]: 1 }, tombstones: {} }));
    expect(await a.store.list()).toHaveLength(1);
    const filesBefore = Object.keys(server.files()).sort();

    expect((await a.ctl.clearDevice()).ok).toBe(true);
    expect(await a.store.list()).toHaveLength(0);
    expect(a.storage.map.has(LIBRARY_KEY)).toBe(false);
    expect(a.storage.map.has(SYNC_META_KEY)).toBe(false);
    expect(a.legacy.items.size).toBe(0);
    expect(a.ctl.getSnapshot().open).toBeNull();
    expect(a.ctl.getSnapshot().library).toHaveLength(0);
    expect(server.calls.deleteStory).toBe(0);
    expect(server.calls.deleteLibraryConflict).toBe(0);
    expect(Object.keys(server.files()).sort()).toEqual(filesBefore);

    expect((await a.ctl.sync()).ok).toBe(true);
    expect(entry(a, story.id)?.stored).toBe('both');
    expect((await a.ctl.unlock(story.id, PASSWORD)).ok).toBe(true);
    await a.ctl.lock();
    server.cleanup();
  }, T);
});
