import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { hydrateStory, LIBRARY_KEY, saveLibrary, serializeSave, type MediaExport } from '../src/core/storage.ts';
import { MARKER, MEDIA_A, MEDIA_B, PASSWORD, PNG, richStory as richRaw } from './sn008-vault-fixtures.ts';
import { makeDevice, makeServer, mapStorage } from './sn008-vault-harness.ts';
import { remapIds } from './sn015-fixtures.ts';
import type { Story } from '../src/core/types.ts';

const T = 120_000;
const clone = <V,>(v: V): V => JSON.parse(JSON.stringify(v)) as V;
const richStory = (): Story => hydrateStory({ ...clone(richRaw()), title: 'Legacy story' })!;
const b64 = Buffer.from(PNG).toString('base64');
// MEDIA_C is deliberately absent so migration has one missing image to report
const media = (): MediaExport[] => [MEDIA_A, MEDIA_B].map((id) => ({ id, type: 'image/png', data: b64 }));

function legacyStorage(story: Story) {
  const storage = mapStorage();
  expect(saveLibrary(storage, { stories: [story], activeId: story.id }).ok).toBe(true);
  return storage;
}
const wait = async (d: ReturnType<typeof makeDevice>) => {
  while (d.ctl.getSnapshot().busy || d.ctl.getSnapshot().sync.state === 'running') await new Promise((r) => setTimeout(r, 5));
};
const recText = async (d: ReturnType<typeof makeDevice>, id: string) => JSON.stringify(await d.store.get(id));

describe('vault controller legacy migration', () => {
  it('migrates a browser story verified, keeps originals, and removes each readable copy only on request', async () => {
    const story = richStory();
    const storage = legacyStorage(story);
    const before = storage.map.get(LIBRARY_KEY);
    const d = makeDevice(null, { legacy: media(), storage });
    await d.ctl.start();

    const entry = d.ctl.getSnapshot().legacy.find((l) => l.id === story.id)!;
    expect(entry.sources).toEqual(['browser']);
    expect(entry.images).toBe(2);
    expect(entry.missingImages).toBe(1);
    expect(entry.protectedCopy).toBe(false);

    const weak = await d.ctl.migrate([story.id], 'short', false);
    expect(weak.ok ? 'ok' : weak.code).toBe('weak-password');
    expect(await d.store.list()).toHaveLength(0);

    const r = await d.ctl.migrate([story.id], PASSWORD, true);
    expect(r.ok).toBe(true);
    const out = r.ok ? r.value : null;
    expect(out!.recoveryKey).toBeTruthy();
    const o = out!.outcomes[0]!;
    expect(o.ok && o.verified).toBe(true);
    expect(o.message).toContain('1');
    expect(o.readable.map((x) => x.kind).sort()).toEqual(['browser-library', 'browser-media']);

    // originals untouched, no plaintext backup, nothing readable in the vault record
    expect(storage.map.get(LIBRARY_KEY)).toBe(before);
    expect([...storage.map.keys()].some((k) => k.endsWith('.corrupt'))).toBe(false);
    expect(d.legacy.items.size).toBe(2);
    const raw = await recText(d, story.id);
    for (const s of [MARKER, b64, PASSWORD, MEDIA_A, MEDIA_B]) expect(raw).not.toContain(s);
    const rec = (await d.store.get(story.id))!;
    expect(rec.journal).toBe('sealed');
    expect(rec.remnants.sort()).toEqual(['browser-library', 'browser-media']);

    expect((await d.ctl.unlock(story.id, PASSWORD)).ok).toBe(true);
    const sealed = remapIds(d.ctl.getSnapshot().open!.story, story, [MEDIA_A, MEDIA_B]);
    expect(sealed.ids.size).toBe(2);
    expect(d.ctl.getSnapshot().open!.story).toEqual(sealed.value);
    await d.ctl.lock();

    // migrating again is refused rather than overwriting the protected copy
    const again = await d.ctl.migrate([story.id], PASSWORD, false);
    const a = again.ok ? again.value.outcomes[0]! : null;
    expect(a!.ok).toBe(false);

    expect((await d.ctl.removeReadable(story.id, { kind: 'browser-media', count: 2 })).ok).toBe(true);
    expect(d.legacy.items.size).toBe(0);
    expect(storage.map.get(LIBRARY_KEY)).toBe(before);
    expect((await d.store.get(story.id))!.journal).toBe('sealed');

    expect((await d.ctl.removeReadable(story.id, { kind: 'browser-library' })).ok).toBe(true);
    expect(storage.map.has(LIBRARY_KEY)).toBe(false);
    const done = (await d.store.get(story.id))!;
    expect(done.remnants).toEqual([]);
    expect(done.journal).toBe('complete');
    expect(d.ctl.getSnapshot().legacy.find((l) => l.id === story.id)).toBeUndefined();
  }, T);

  it('removes readable images truthfully in either order and keeps images another story still uses', async () => {
    for (const order of ['library-first', 'media-first'] as const) {
      const story = richStory();
      const storage = legacyStorage(story);
      const d = makeDevice(null, { legacy: media(), storage });
      await d.ctl.start();
      expect((await d.ctl.migrate([story.id], PASSWORD, false)).ok).toBe(true);
      const lib = () => d.ctl.removeReadable(story.id, { kind: 'browser-library' });
      const img = () => d.ctl.removeReadable(story.id, { kind: 'browser-media', count: 2 });
      for (const step of order === 'library-first' ? [lib, img] : [img, lib]) expect((await step()).ok).toBe(true);
      expect(d.legacy.items.size).toBe(0);
      expect(storage.map.has(LIBRARY_KEY)).toBe(false);
      expect(storage.map.has('sillynexus.vault.verified.v1')).toBe(false);
      const rec = (await d.store.get(story.id))!;
      expect(rec.remnants).toEqual([]);
      expect(rec.journal).toBe('complete');
    }
  }, T);

  it('keeps a shared image and a truthful remnant until the other story no longer uses it', async () => {
    const story = richStory();
    const other = { ...clone(story), id: 'other-legacy-story', title: 'Other legacy story' };
    const storage = mapStorage();
    expect(saveLibrary(storage, { stories: [story, other], activeId: story.id }).ok).toBe(true);
    const d = makeDevice(null, { legacy: media(), storage });
    await d.ctl.start();
    expect((await d.ctl.migrate([story.id], PASSWORD, false)).ok).toBe(true);

    expect((await d.ctl.removeReadable(story.id, { kind: 'browser-library' })).ok).toBe(true);
    const r = await d.ctl.removeReadable(story.id, { kind: 'browser-media', count: 2 });
    expect(r.ok).toBe(false);
    expect(d.legacy.items.size).toBe(2);
    expect((await d.store.get(story.id))!.remnants).toEqual(['browser-media']);
    const entry = d.ctl.getSnapshot().library.find((e) => e.id === story.id)!;
    expect(entry.readable).toEqual([{ kind: 'browser-media', count: 2 }]);

    // once the other story is gone from the old library the images are removable
    expect(saveLibrary(storage, { stories: [], activeId: '' }).ok).toBe(true);
    await d.ctl.refresh();
    expect((await d.ctl.removeReadable(story.id, { kind: 'browser-media', count: 2 })).ok).toBe(true);
    expect(d.legacy.items.size).toBe(0);
    const rec = (await d.store.get(story.id))!;
    expect(rec.remnants).toEqual([]);
    expect(rec.journal).toBe('complete');
  }, T);

  it('reports a failure and keeps the remnant when an image cannot be removed', async () => {
    const story = richStory();
    const storage = legacyStorage(story);
    const d = makeDevice(null, { legacy: media(), storage });
    await d.ctl.start();
    expect((await d.ctl.migrate([story.id], PASSWORD, false)).ok).toBe(true);
    const real = d.legacy.remove;
    d.legacy.remove = async () => 0;
    const r = await d.ctl.removeReadable(story.id, { kind: 'browser-media', count: 2 });
    expect(r.ok).toBe(false);
    expect((await d.store.get(story.id))!.remnants).toContain('browser-media');
    d.legacy.remove = real;
    expect((await d.ctl.removeReadable(story.id, { kind: 'browser-media', count: 2 })).ok).toBe(true);
    expect(d.legacy.items.size).toBe(0);
  }, T);

  it('never rewrites or backs up a corrupt legacy library', async () => {
    const storage = mapStorage();
    storage.map.set(LIBRARY_KEY, '{ not json ' + MARKER);
    const d = makeDevice(null, { storage });
    await d.ctl.start();
    await d.ctl.refresh();
    expect(storage.map.get(LIBRARY_KEY)).toBe('{ not json ' + MARKER);
    expect([...storage.map.keys()].filter((k) => k !== LIBRARY_KEY)).toEqual([]);
    expect(d.ctl.getSnapshot().legacy).toEqual([]);
  }, T);

  it('refuses to remove a readable copy before the story is protected', async () => {
    const story = richStory();
    const storage = legacyStorage(story);
    const d = makeDevice(null, { legacy: media(), storage });
    await d.ctl.start();
    const r = await d.ctl.removeReadable(story.id, { kind: 'browser-library' });
    expect(r.ok ? 'ok' : r.code).toBe('not-found');
    expect(storage.map.has(LIBRARY_KEY)).toBe(true);
  }, T);

  it('migrates a server legacy file, replaces it with the sealed copy, and removes readable conflict copies', async () => {
    const story = richStory();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn008-mig-'));
    fs.writeFileSync(path.join(dir, `${story.id}.json`), serializeSave([story], media()));
    fs.writeFileSync(path.join(dir, `${story.id}.conflict-123.json`), serializeSave([story], media()));
    const server = makeServer(dir);
    const d = makeDevice(server);
    await d.ctl.start();
    d.ctl.setRemote(true);
    await wait(d);
    await d.ctl.refresh();

    const entry = d.ctl.getSnapshot().legacy.find((l) => l.id === story.id)!;
    expect(entry.sources).toEqual(['server']);
    expect(entry.images).toBe(2);

    const r = await d.ctl.migrate([story.id], PASSWORD, false);
    expect(r.ok).toBe(true);
    const o = r.ok ? r.value.outcomes[0]! : null;
    expect(o!.ok && o!.verified).toBe(true);

    const files = server.files();
    expect(files[`${story.id}.json`]).not.toContain(MARKER);
    expect(JSON.parse(files[`${story.id}.json`]!).format).not.toBe('sillynexus-save');
    const rec = (await d.store.get(story.id))!;
    expect(rec.remnants).not.toContain('server-file');

    // the readable conflict copy is still on the server until the user removes it
    const name = `${story.id}.conflict-123.json`;
    expect(files[name]).toContain(MARKER);
    expect(d.ctl.getSnapshot().conflicts.find((c) => c.name === name)?.readable).toBe(true);
    expect((await d.ctl.removeReadable(story.id, { kind: 'server-conflict', name })).ok).toBe(true);
    expect(Object.keys(server.files()).some((n) => n.includes('.conflict-'))).toBe(false);
    expect(server.calls.deleteLibraryConflict).toBe(1);
    server.cleanup();
  }, T);

  it('keeps the readable server file and says so when the replacement is refused, and removes it only on request', async () => {
    const story = richStory();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn008-mig-'));
    fs.writeFileSync(path.join(dir, `${story.id}.json`), serializeSave([story], media()));
    const server = makeServer(dir);
    const realPut = server.remote.putStory;
    let refuse = true;
    server.remote.putStory = async (...args) => (refuse ? { ok: false, status: 409, message: 'The legacy story changed on the server; nothing was replaced.' } : realPut(...args));
    const d = makeDevice(server);
    await d.ctl.start();
    d.ctl.setRemote(true);
    await wait(d);
    await d.ctl.refresh();

    const r = await d.ctl.migrate([story.id], PASSWORD, false);
    const o = r.ok ? r.value.outcomes[0]! : null;
    expect(o!.ok).toBe(true);
    expect(o!.message).toContain('still there');
    expect(server.files()[`${story.id}.json`]).toContain(MARKER);
    const rec = (await d.store.get(story.id))!;
    expect(rec.remnants).toContain('server-file');
    expect(rec.journal).not.toBe('complete');
    expect(await recText(d, story.id)).not.toContain(MARKER);

    refuse = false;
    expect((await d.ctl.removeReadable(story.id, { kind: 'server-file' })).ok).toBe(true);
    expect(server.files()[`${story.id}.json`]).toBeUndefined();
    expect((await d.store.get(story.id))!.remnants).not.toContain('server-file');
    server.cleanup();
  }, T);
});
