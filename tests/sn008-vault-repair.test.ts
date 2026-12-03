import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { hydrateStory, LIBRARY_KEY, saveLibrary } from '../src/core/storage.ts';
import type { Story } from '../src/core/types.ts';
import { createVaultController } from '../src/core/vaultController.ts';
import { VERIFIED_KEY } from '../src/core/vaultLegacy.ts';
import { MARKER, MEDIA_A, MEDIA_B, PASSWORD, PASSWORD2, PNG, richStory as richRaw } from './sn008-vault-fixtures.ts';
import { makeDevice, makeServer, mapStorage, type Device } from './sn008-vault-harness.ts';

const T = 120_000;
const clone = <V,>(v: V): V => JSON.parse(JSON.stringify(v)) as V;
const story0 = (title: string): Story => hydrateStory({ ...clone(richRaw()), title })!;
const must = <V,>(r: { ok: boolean; value?: V; message?: string }): V => {
  if (!r.ok) throw new Error(`unexpected failure: ${r.message}`);
  return r.value as V;
};
const code = (r: { ok: boolean; code?: string }) => (r.ok ? 'ok' : r.code);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const idle = async (d: Device) => {
  while (d.ctl.getSnapshot().busy || d.ctl.getSnapshot().sync.state === 'running') await sleep(5);
};
const legacyOf = (d: Device, id: string) => d.ctl.getSnapshot().legacy.find((l) => l.id === id);
const cardOf = (d: Device, id: string) => d.ctl.getSnapshot().library.find((e) => e.id === id);
const conflictFiles = (s: ReturnType<typeof makeServer>) => Object.keys(s.files()).filter((n) => n.includes('.conflict-'));

function legacyStorage(story: Story) {
  const storage = mapStorage();
  expect(saveLibrary(storage, { stories: [story], activeId: story.id }).ok).toBe(true);
  return storage;
}
async function online(d: Device) {
  await d.ctl.start();
  d.ctl.setRemote(true);
  await sleep(1);
  await idle(d);
}
async function edit(d: Device, text: string) {
  const o = d.ctl.getSnapshot().open!;
  expect(d.ctl.update(o.epoch, { ...clone(o.story), premise: text }).ok).toBe(true);
  expect((await d.ctl.flush()).ok).toBe(true);
}

describe('SN-008K repair: verified-source tracking (R1)', () => {
  it('keeps an interrupted migration visibly incomplete, never uploads it, and retries it in place', async () => {
    const story = story0('Interrupted story');
    const storage = legacyStorage(story);
    const first = makeDevice(null, { storage });
    await first.ctl.start();
    const r = must(await first.ctl.migrate([story.id], PASSWORD, false));
    expect(r.outcomes[0]!.verified).toBe(true);
    // the state a crash between sealing and reopen-compare leaves behind
    const rec = (await first.store.get(story.id))!;
    expect((await first.store.put({ ...rec, remnants: [...rec.remnants, 'unverified'] }, rec.updatedAt)).ok).toBe(true);
    storage.removeItem(VERIFIED_KEY);

    const server = makeServer();
    const ctl = createVaultController({ store: first.store, storage, legacyMedia: first.legacy, remote: server.remote, saveDelayMs: 5, autoSyncDelayMs: 0, now: () => (first.clock.t += 10) });
    const d: Device = { ...first, ctl };
    await online(d);
    expect(legacyOf(d, story.id)).toMatchObject({ protectedCopy: true, leftover: 'differs' });
    expect(cardOf(d, story.id)!.readable).toEqual([]);
    expect(Object.keys(server.files()).some((n) => n.startsWith(story.id))).toBe(false);
    expect(code(await d.ctl.removeReadable(story.id, { kind: 'browser-library' }))).toBe('conflict');
    expect(storage.map.has(LIBRARY_KEY)).toBe(true);

    const wrong = must(await d.ctl.migrate([story.id], PASSWORD2, false)).outcomes[0]!;
    expect(wrong.ok).toBe(false);
    expect(wrong.message).toContain('different password');
    expect((await d.store.get(story.id))!.remnants).toContain('unverified');

    const retry = must(await d.ctl.migrate([story.id], PASSWORD, false)).outcomes[0]!;
    expect(retry).toMatchObject({ id: story.id, ok: true, verified: true });
    expect(await d.store.list()).toHaveLength(1);
    expect((await d.store.get(story.id))!.remnants).not.toContain('unverified');
    expect(legacyOf(d, story.id)!.leftover).toBe('same');
    await idle(d);
    expect(Object.keys(server.files()).some((n) => n === `${story.id}.json`)).toBe(true);
    expect((await d.ctl.removeReadable(story.id, { kind: 'browser-library' })).ok).toBe(true);
    expect(storage.map.has(LIBRARY_KEY)).toBe(false);
    server.cleanup();
  }, T);

  it('treats another copy of a protected story as different: refuses removal, protects it separately with new ids', async () => {
    const server = makeServer();
    const base = story0('Shared story');
    const a = makeDevice(server, { storage: legacyStorage({ ...clone(base), premise: 'version A' }) });
    const otherCopy: Story = { ...clone(base), premise: `version B ${MARKER}`, updatedAt: base.updatedAt + 5000 };
    const bStorage = legacyStorage(otherCopy);
    const b = makeDevice(server, { storage: bStorage });
    await online(a);
    const ra = must(await a.ctl.migrate([base.id], PASSWORD, false)).outcomes[0]!;
    expect(ra).toMatchObject({ id: base.id, ok: true, verified: true });
    expect(legacyOf(a, base.id)).toMatchObject({ protectedCopy: true, leftover: 'same' });
    await idle(a);

    await online(b);
    const before = (await b.store.get(base.id))!;
    expect(legacyOf(b, base.id)).toMatchObject({ protectedCopy: true, leftover: 'differs' });
    expect(cardOf(b, base.id)!.readable).toEqual([]);
    const libBefore = bStorage.map.get(LIBRARY_KEY);
    expect(code(await b.ctl.removeReadable(base.id, { kind: 'browser-library' }))).toBe('conflict');
    expect(bStorage.map.get(LIBRARY_KEY)).toBe(libBefore);

    const rb = must(await b.ctl.migrate([base.id], PASSWORD, false)).outcomes[0]!;
    expect(rb.ok && rb.verified).toBe(true);
    expect(rb.id).not.toBe(base.id);
    expect(rb.title).toBe('Shared story (other copy)');
    expect(rb.readable).toEqual([{ kind: 'browser-library' }]);
    expect((await b.store.get(base.id))!.envelope).toBe(before.envelope);
    expect(legacyOf(b, base.id)!.leftover).toBe('same');
    expect(bStorage.map.get(LIBRARY_KEY)).toBe(libBefore);

    must(await b.ctl.unlock(rb.id, PASSWORD));
    const sep = b.ctl.getSnapshot().open!.story;
    expect(sep.premise).toBe(`version B ${MARKER}`);
    expect(sep.turns.map((t) => t.id)).not.toEqual(otherCopy.turns.map((t) => t.id));
    expect((await b.ctl.lock()).ok).toBe(true);

    expect((await b.ctl.removeReadable(rb.id, { kind: 'browser-library' })).ok).toBe(true);
    expect(bStorage.map.has(LIBRARY_KEY)).toBe(false);
    server.cleanup();
  }, T);

  it('records only images actually sealed, so removing browser images never deletes one the protected story lacks', async () => {
    const story = story0('Partly sealed images');
    const storage = legacyStorage(story);
    const png = Buffer.from(PNG).toString('base64');
    const junk = Buffer.from('not an image at all').toString('base64');
    const d = makeDevice(null, { storage, legacy: [{ id: MEDIA_A, type: 'image/png', data: png }, { id: MEDIA_B, type: 'image/png', data: junk }] });
    await d.ctl.start();
    const o = must(await d.ctl.migrate([story.id], PASSWORD, false)).outcomes[0]!;
    expect(o.ok && o.verified).toBe(true);
    expect(o.message).toContain('2 referenced image(s)'); // one absent, one unreadable
    expect(o.readable).toContainEqual({ kind: 'browser-media', count: 1 });
    must(await d.ctl.removeReadable(story.id, { kind: 'browser-media', count: 1 }));
    expect([...d.legacy.items.keys()]).toEqual([MEDIA_B]);
  }, T);

  it('refuses to remove a verified browser copy that changed afterwards', async () => {
    const story = story0('Edited elsewhere');
    const storage = legacyStorage(story);
    const d = makeDevice(null, { storage });
    await d.ctl.start();
    must(await d.ctl.migrate([story.id], PASSWORD, false));
    expect(saveLibrary(storage, { stories: [{ ...clone(story), premise: 'changed in another tab' }], activeId: story.id }).ok).toBe(true);
    await d.ctl.refresh();
    expect(legacyOf(d, story.id)!.leftover).toBe('differs');
    expect(cardOf(d, story.id)!.readable.some((c) => c.kind === 'browser-library')).toBe(false);
    const changed = storage.map.get(LIBRARY_KEY);
    expect(code(await d.ctl.removeReadable(story.id, { kind: 'browser-library' }))).toBe('conflict');
    expect(storage.map.get(LIBRARY_KEY)).toBe(changed);
  }, T);
});

describe('SN-008K repair: sync deletions and conflicts (R2, R3)', () => {
  async function pair() {
    const server = makeServer();
    const a = makeDevice(server);
    const b = makeDevice(server);
    b.clock.t += 200_000_000_000;
    await online(a);
    await online(b);
    return { server, a, b };
  }

  it('applies deletions made on another device without resurrecting them, except open or locally changed copies', async () => {
    const { server, a, b } = await pair();
    const x = story0('Deleted elsewhere');
    const y = story0('Edited here');
    const keep = story0('Stays on the server');
    must(await a.ctl.create({ story: clone(x), password: PASSWORD, recovery: false }));
    must(await a.ctl.create({ story: clone(y), password: PASSWORD, recovery: false }));
    must(await a.ctl.create({ story: clone(keep), password: PASSWORD, recovery: false }));
    must(await a.ctl.sync());
    must(await b.ctl.sync());
    expect(await b.store.list()).toHaveLength(3);

    must(await b.ctl.unlock(y.id, PASSWORD));
    await edit(b, 'changed on b');
    expect((await b.ctl.lock()).ok).toBe(true);
    must(await b.ctl.unlock(x.id, PASSWORD));
    must(await a.ctl.remove(x.id));
    must(await a.ctl.remove(y.id));
    expect(server.files()[`${x.id}.json`]).toBeUndefined();
    const tomb = JSON.parse(server.files()[`${x.id}.deleted.json`]!) as Record<string, unknown>;
    expect(Object.keys(tomb).sort()).toEqual(['deletedAt', 'id']);
    expect((await server.lib.list()).deleted.map((d) => d.id).sort()).toEqual([x.id, y.id].sort());

    must(await b.ctl.sync());
    expect(await b.store.get(x.id)).not.toBeNull(); // open: left alone
    expect(server.files()[`${x.id}.json`]).toBeUndefined();
    expect(server.files()[`${y.id}.json`]).toBeDefined(); // changed locally: uploaded again, tombstone cleared
    expect((await server.lib.list()).deleted.map((d) => d.id)).toEqual([x.id]);
    expect(await b.store.get(keep.id)).not.toBeNull();
    expect((await b.ctl.lock()).ok).toBe(true);
    must(await b.ctl.sync());
    expect(await b.store.get(x.id)).toBeNull();
    expect(server.files()[`${x.id}.json`]).toBeUndefined();
    must(await b.ctl.sync());
    expect(server.files()[`${x.id}.json`]).toBeUndefined();
    server.cleanup();
  }, T);

  it('re-uploads a story that is merely missing from the server (no tombstone), healing a lost file', async () => {
    const { server, a } = await pair();
    const x = story0('Lost on the server');
    must(await a.ctl.create({ story: clone(x), password: PASSWORD, recovery: false }));
    must(await a.ctl.sync());
    rmSync(join(server.dir, `${x.id}.json`));
    server.reload();
    expect((await server.lib.list()).stories).toHaveLength(0);
    must(await a.ctl.sync());
    expect(await a.store.get(x.id)).not.toBeNull();
    expect(server.files()[`${x.id}.json`]).toBe((await a.store.get(x.id))!.envelope);
    expect(cardOf(a, x.id)!.sync).toBe('synced');
    server.cleanup();
  }, T);

  it('stops re-uploading a version that lost a conflict: two syncs make exactly one conflict copy', async () => {
    const { server, a, b } = await pair();
    const x = story0('Conflicted');
    must(await a.ctl.create({ story: clone(x), password: PASSWORD, recovery: false }));
    must(await a.ctl.sync());
    must(await b.ctl.sync());
    must(await b.ctl.unlock(x.id, PASSWORD));
    await edit(b, 'newer on b');
    must(await b.ctl.sync());
    expect((await b.ctl.lock()).ok).toBe(true);

    must(await a.ctl.unlock(x.id, PASSWORD));
    await edit(a, 'older on a');
    await a.ctl.sync();
    expect(conflictFiles(server)).toHaveLength(1);
    const o = a.ctl.getSnapshot().open!;
    expect(o.newer).toBe(true);
    expect(o.save.state).toBe('failed');
    expect(o.save.message).toContain('conflict copy');
    expect(cardOf(a, x.id)!.sync).toBe('conflict');

    await edit(a, 'still older on a');
    await a.ctl.sync();
    expect(conflictFiles(server)).toHaveLength(1);
    expect(a.ctl.getSnapshot().open!.save.state).toBe('failed');

    // edits made after the conflict are uploaded as a second conflict copy before the newer version is applied
    must(await a.ctl.reloadOpen());
    expect(a.ctl.getSnapshot().open!.newer).toBe(false);
    expect(a.ctl.getSnapshot().open!.story.premise).toBe('newer on b');
    expect(conflictFiles(server)).toHaveLength(2);
    await a.ctl.sync();
    await a.ctl.sync();
    expect(conflictFiles(server)).toHaveLength(2);
    server.cleanup();
  }, T);

  it('after a lost conflict with no later edits, the server version replaces the local one on the next sync', async () => {
    const { server, a, b } = await pair();
    const x = story0('Conflicted then closed');
    must(await a.ctl.create({ story: clone(x), password: PASSWORD, recovery: false }));
    must(await a.ctl.sync());
    must(await b.ctl.sync());
    must(await b.ctl.unlock(x.id, PASSWORD));
    await edit(b, 'newer on b');
    must(await b.ctl.sync());
    expect((await b.ctl.lock()).ok).toBe(true);

    must(await a.ctl.unlock(x.id, PASSWORD));
    await edit(a, 'older on a');
    await a.ctl.sync();
    expect(conflictFiles(server)).toHaveLength(1);
    a.ctl.discard();
    must(await a.ctl.sync());
    expect(conflictFiles(server)).toHaveLength(1);
    must(await a.ctl.unlock(x.id, PASSWORD));
    expect(a.ctl.getSnapshot().open!.story.premise).toBe('newer on b');
    expect(a.ctl.getSnapshot().open!.newer).toBe(false);
    server.cleanup();
  }, T);
  it('Reload after a lost conflict opens the newer version even when later local edits win by timestamp', async () => {
    const { server, a, b } = await pair();
    const x = story0('Reload swaps');
    must(await a.ctl.create({ story: clone(x), password: PASSWORD, recovery: false }));
    must(await a.ctl.sync());
    must(await b.ctl.sync());
    must(await b.ctl.unlock(x.id, PASSWORD));
    await edit(b, 'newer on b');
    must(await b.ctl.sync());
    expect((await b.ctl.lock()).ok).toBe(true);

    must(await a.ctl.unlock(x.id, PASSWORD));
    await edit(a, 'older on a');
    await a.ctl.sync();
    expect(conflictFiles(server)).toHaveLength(1);
    a.clock.t = b.clock.t + 1_000_000; // later local edits now carry later timestamps than the other device's version
    await edit(a, 'later on a');
    must(await a.ctl.reloadOpen());
    expect(a.ctl.getSnapshot().open!.story.premise).toBe('newer on b');
    expect(a.ctl.getSnapshot().open!.newer).toBe(false);
    expect(conflictFiles(server)).toHaveLength(2);
    must(await a.ctl.sync());
    expect(conflictFiles(server)).toHaveLength(2);

    must(await b.ctl.sync());
    must(await b.ctl.unlock(x.id, PASSWORD));
    expect(b.ctl.getSnapshot().open!.story.premise).toBe('newer on b');
    expect((await b.ctl.lock()).ok).toBe(true);

    // both of a's versions remain recoverable from the conflict copies
    const ids: string[] = [];
    for (const c of a.ctl.getSnapshot().conflicts) ids.push(must(await a.ctl.resolveConflict(c.name, 'keep-separate', PASSWORD)).id!);
    expect((await a.ctl.lock()).ok).toBe(true);
    const premises: string[] = [];
    for (const id of ids) {
      must(await a.ctl.unlock(id, PASSWORD));
      premises.push(a.ctl.getSnapshot().open!.story.premise);
      expect((await a.ctl.lock()).ok).toBe(true);
    }
    expect(premises.sort()).toEqual(['later on a', 'older on a']);
    server.cleanup();
  }, T);
});

describe('SN-008K repair: closing during async work (R4, R5, R6)', () => {
  it('discarding during a save keeps the previous record and never stores zeroed media', async () => {
    const d = makeDevice(null);
    await d.ctl.start();
    const story = story0('Slow save');
    must(await d.ctl.create({ story: clone(story), media: [{ id: 'aaaaaaaaaaaaaaaa', type: 'image/png', bytes: PNG.slice() }], password: PASSWORD, recovery: false, open: true }));
    const imgId = (JSON.parse((await d.store.get(story.id))!.envelope) as { media: string[] }).media[0]!;
    expect(imgId).toMatch(/^[0-9a-f]{32}$/);
    const before = (await d.store.get(story.id))!.envelope;
    const unsub = d.ctl.subscribe(() => {
      if (d.ctl.getSnapshot().open?.save.state === 'saving') d.ctl.discard();
    });
    const epoch = d.ctl.getSnapshot().open!.epoch;
    must(await d.ctl.putMedia(epoch, new File([PNG.slice()], 'b.png', { type: 'image/png' })));
    for (let i = 0; i < 100 && d.ctl.getSnapshot().open; i++) await sleep(5);
    await sleep(100);
    unsub();
    expect(d.ctl.getSnapshot().open).toBeNull();
    expect((await d.store.get(story.id))!.envelope).toBe(before);
    must(await d.ctl.unlock(story.id, PASSWORD));
    expect(d.ctl.mediaUrl(imgId)).not.toBeNull();
    must(await d.ctl.flush());
    must(await d.ctl.lock());
  }, T);

  it('a discard while unlock is in flight leaves nothing open', async () => {
    const d = makeDevice(null);
    await d.ctl.start();
    const story = story0('Stale unlock');
    must(await d.ctl.create({ story: clone(story), password: PASSWORD, recovery: false }));
    const pending = d.ctl.unlock(story.id, PASSWORD);
    await sleep(1);
    d.ctl.discard();
    const r = await pending;
    expect(code(r)).toBe('locked');
    expect(d.ctl.getSnapshot().open).toBeNull();
    expect(d.ctl.mediaUrl('aaaaaaaaaaaaaaaa')).toBeNull();
  }, T);

  it('lock waits for a running sync instead of returning busy', async () => {
    const server = makeServer();
    const d = makeDevice(server);
    await online(d);
    const story = story0('Lock during sync');
    must(await d.ctl.create({ story: clone(story), password: PASSWORD, recovery: false, open: true }));
    await edit(d, 'pending change');
    const s = d.ctl.sync();
    expect(d.ctl.getSnapshot().busy?.op).toBe('sync');
    const l = await d.ctl.lock();
    expect(l.ok).toBe(true);
    expect((await s).ok).toBe(true);
    expect(d.ctl.getSnapshot().open).toBeNull();
    server.cleanup();
  }, T);

  it('lock gives up with busy after a bounded wait when a remote call never returns', async () => {
    const server = makeServer();
    const remote = { ...server.remote, listLibrary: () => new Promise<never>(() => undefined) };
    const d = makeDevice(null);
    const ctl = createVaultController({ store: d.store, storage: d.storage, legacyMedia: d.legacy, remote, saveDelayMs: 5, autoSyncDelayMs: 0, now: () => (d.clock.t += 10) });
    await ctl.start();
    const story = story0('Stuck sync');
    must(await ctl.create({ story: clone(story), password: PASSWORD, recovery: false, open: true }));
    ctl.setRemote(true);
    await sleep(5);
    expect(ctl.getSnapshot().busy?.op).toBe('sync');
    vi.useFakeTimers();
    try {
      const pending = ctl.lock();
      await vi.advanceTimersByTimeAsync(9_000);
      let settled = false;
      void pending.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(code(await pending)).toBe('busy');
    } finally { vi.useRealTimers(); }
    expect(ctl.getSnapshot().open).not.toBeNull();
    ctl.discard();
    expect(ctl.getSnapshot().open).toBeNull();
    server.cleanup();
  }, T);
});
