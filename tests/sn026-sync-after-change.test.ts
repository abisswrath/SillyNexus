import { describe, expect, it } from 'vitest';
import { hydrateStory } from '../src/core/storage.ts';
import { MEDIA_A, MEDIA_B, MEDIA_C, PASSWORD, PNG, richStory as richRaw } from './sn008-vault-fixtures.ts';
import { makeDevice, makeServer, type Device, type Server } from './sn008-vault-harness.ts';
import type { Story } from '../src/core/types.ts';

const T = 120_000;
const clone = <V,>(v: V): V => JSON.parse(JSON.stringify(v)) as V;
const richStory = (title = 'Auto sync story'): Story => hydrateStory({ ...clone(richRaw()), title })!;
const must = <V,>(r: { ok: boolean; value?: V; message?: string }): V => {
  if (!r.ok) throw new Error(`unexpected failure: ${r.message}`);
  return r.value as V;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 15_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await sleep(10);
  }
}
const idle = (d: Device) => until(() => !d.ctl.getSnapshot().busy && d.ctl.getSnapshot().sync.state !== 'running');
async function online(d: Device) {
  await d.ctl.start();
  d.ctl.setRemote(true);
  await idle(d);
}
async function edit(d: Device, text: string) {
  const o = d.ctl.getSnapshot().open!;
  d.ctl.update(o.epoch, { ...clone(o.story), premise: text });
  expect((await d.ctl.flush()).ok).toBe(true);
}
/** What another device reads after syncing: proves the change reached the server. */
async function premiseOn(d: Device, id: string): Promise<string> {
  must(await d.ctl.sync());
  must(await d.ctl.unlock(id, PASSWORD));
  const premise = d.ctl.getSnapshot().open!.story.premise;
  must(await d.ctl.lock());
  return premise;
}
const onServer = (s: Server, id: string) => Object.keys(s.files()).includes(`${id}.json`);
const copiesOf = (s: Server, id: string) => Object.keys(s.files()).filter((n) => n.startsWith(`${id}.conflict-`));

/** Two devices change the same synced version; b is later, so its version wins and a's is kept as a conflict copy. */
async function conflicted(server: Server) {
  const a = makeDevice(server);
  const b = makeDevice(server);
  b.clock.t += 200_000_000_000;
  await online(a);
  await online(b);
  const story = richStory('Conflicted story');
  // images the story references, so locking keeps them and saves nothing new
  const media = [MEDIA_A, MEDIA_B, MEDIA_C].map((mid) => ({ id: mid, type: 'image/png' as const, bytes: PNG.slice() }));
  must(await a.ctl.create({ story: clone(story), media, password: PASSWORD, recovery: false, open: true }));
  must(await a.ctl.sync());
  must(await b.ctl.sync());
  must(await b.ctl.unlock(story.id, PASSWORD));
  await edit(a, 'from device a');
  await edit(b, 'from device b');
  must(await a.ctl.sync());
  must(await b.ctl.sync());
  expect(copiesOf(server, story.id)).toHaveLength(1);
  expect(server.mediaFiles(story.id).length).toBeGreaterThan(0);
  must(await a.ctl.lock());
  must(await b.ctl.lock());
  expect(copiesOf(server, story.id)).toHaveLength(1);
  // a takes the winning version, so its next delete is not refused as a concurrent change
  must(await a.ctl.sync());
  expect(copiesOf(server, story.id)).toHaveLength(1);
  return { a, b, id: story.id };
}

describe('SN-026 upload after changes', () => {
  it('uploads saved changes after a quiet period, once for several quick saves, with no Sync now', async () => {
    const server = makeServer();
    const a = makeDevice(server, { autoSyncDelayMs: 1500 });
    const b = makeDevice(server);
    await online(a);
    await online(b);
    const story = richStory();
    must(await a.ctl.create({ story: clone(story), password: PASSWORD, recovery: false, open: true }));
    // a new story travels too
    await until(() => onServer(server, story.id));
    await idle(a);

    const before = server.calls.putStory;
    await edit(a, 'one');
    await edit(a, 'two');
    await edit(a, 'three');
    expect(server.calls.putStory).toBe(before);
    await until(() => server.calls.putStory > before);
    await idle(a);
    await sleep(1800);
    expect(server.calls.putStory).toBe(before + 1);
    expect(await premiseOn(b, story.id)).toBe('three');

    a.ctl.setRemote(false);
    server.cleanup();
  }, T);

  it('runs a pending upload at once when asked (tab hidden), and schedules nothing while signed out', async () => {
    const server = makeServer();
    const a = makeDevice(server, { autoSyncDelayMs: 60_000 });
    await online(a);
    const story = richStory();
    must(await a.ctl.create({ story: clone(story), password: PASSWORD, recovery: false, open: true }));
    must(await a.ctl.syncPending());
    expect(onServer(server, story.id)).toBe(true);

    const before = server.calls.putStory;
    await edit(a, 'just before leaving the tab');
    expect(server.calls.putStory).toBe(before);
    must(await a.ctl.syncPending());
    expect(server.calls.putStory).toBe(before + 1);
    must(await a.ctl.syncPending());
    expect(server.calls.putStory).toBe(before + 1);

    a.ctl.setRemote(false);
    await edit(a, 'signed out');
    must(await a.ctl.syncPending());
    expect(server.calls.putStory).toBe(before + 1);
    server.cleanup();
  }, T);

  it('tries again when another protected operation holds the controller', async () => {
    const server = makeServer();
    const a = makeDevice(server, { autoSyncDelayMs: 200 });
    const b = makeDevice(server);
    await online(a);
    await online(b);
    const other = richStory('Story to delete');
    const story = richStory();
    must(await a.ctl.create({ story: clone(other), password: PASSWORD, recovery: false }));
    must(await a.ctl.create({ story: clone(story), password: PASSWORD, recovery: false, open: true }));
    await until(() => onServer(server, other.id) && onServer(server, story.id));
    await idle(a);

    // a slow delete holds the controller; it uploads nothing of the open story
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const del = server.remote.deleteStory;
    server.remote.deleteStory = async (id, base) => { await gate; return del(id, base); };
    const removing = a.ctl.remove(other.id);
    await until(() => a.ctl.getSnapshot().busy?.op === 'delete');
    const before = server.calls.putStory;
    await edit(a, 'saved while busy');
    await sleep(700);
    expect(server.calls.putStory).toBe(before);
    server.remote.deleteStory = del;
    release();
    must(await removing);
    await until(() => server.calls.putStory > before);
    await idle(a);
    expect(await premiseOn(b, story.id)).toBe('saved while busy');

    a.ctl.setRemote(false);
    server.cleanup();
  }, T);
});

describe('SN-026 conflict copies of deleted stories', () => {
  it('flags a copy whose story is gone as an orphan; deleting it frees its images', async () => {
    const server = makeServer(undefined, { mediaGraceMs: 0 });
    const { id } = await conflicted(server);
    // an older client deleted the story without its copies
    const listed = await server.remote.listLibrary();
    if (!listed.ok) throw new Error(listed.message);
    const meta = listed.stories.find((m) => m.id === id)!;
    expect((await server.remote.deleteStory(id, meta.updatedAt)).ok).toBe(true);
    expect(server.mediaFiles(id).length).toBeGreaterThan(0);

    const c = makeDevice(server);
    await online(c);
    const copies = c.ctl.getSnapshot().conflicts;
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ id, orphan: true, readable: false });
    must(await c.ctl.resolveConflict(copies[0]!.name, 'delete'));
    expect(copiesOf(server, id)).toEqual([]);
    expect(server.mediaFiles(id)).toEqual([]);
    expect(c.ctl.getSnapshot().conflicts).toEqual([]);
    server.cleanup();
  }, T);

  it('a story still in the library is not an orphan', async () => {
    const server = makeServer();
    const { a, id } = await conflicted(server);
    const copy = a.ctl.getSnapshot().conflicts.find((x) => x.id === id);
    expect(copy).toBeTruthy();
    expect(copy!.orphan).toBeUndefined();
    expect(copy!.title).toBe('Conflicted story');
    server.cleanup();
  }, T);

  it('deleting a story deletes its conflict copies and their images', async () => {
    const server = makeServer(undefined, { mediaGraceMs: 0 });
    const { a, b, id } = await conflicted(server);
    const deletes = server.calls.deleteLibraryConflict;
    must(await a.ctl.remove(id));
    expect(onServer(server, id)).toBe(false);
    expect(copiesOf(server, id)).toEqual([]);
    expect(server.calls.deleteLibraryConflict).toBe(deletes + 1);
    expect(server.mediaFiles(id)).toEqual([]);
    expect(a.ctl.getSnapshot().conflicts).toEqual([]);
    must(await b.ctl.sync());
    expect(b.ctl.getSnapshot().conflicts).toEqual([]);
    server.cleanup();
  }, T);

  it('a deletion made offline removes the copies when it reaches the server', async () => {
    const server = makeServer(undefined, { mediaGraceMs: 0 });
    const { a, id } = await conflicted(server);
    a.ctl.setRemote(false);
    must(await a.ctl.remove(id));
    expect(onServer(server, id)).toBe(true);
    expect(copiesOf(server, id)).toHaveLength(1);
    a.ctl.setRemote(true);
    await until(() => !onServer(server, id) && copiesOf(server, id).length === 0);
    await idle(a);
    expect(server.mediaFiles(id)).toEqual([]);
    server.cleanup();
  }, T);
});
