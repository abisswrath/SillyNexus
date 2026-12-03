import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  __setLibraryCoversRuntime, __simulateExternalCoverChange, clearLibraryCovers, COVER_PREF_KEY, createMemoryCoverBackend, libraryCoverProblem, libraryCoversEnabled,
  readLibraryCover, recordLibraryCover, removeLibraryCover, setLibraryCoversEnabled, subscribeLibraryCovers, type CoverThumb,
} from '../src/core/libraryCovers.ts';
import { hydrateStory } from '../src/core/storage.ts';
import type { Story } from '../src/core/types.ts';
import { MEDIA_A, PASSWORD, PNG, richStory as richRaw } from './sn008-vault-fixtures.ts';
import { makeDevice, mapStorage } from './sn008-vault-harness.ts';

const THUMB = Uint8Array.from({ length: 64 }, (_, i) => (i * 7 + 3) & 255);
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const story = (): Story => hydrateStory({ ...clone(richRaw()), title: 'Rich story' })!;
const media = () => [{ id: MEDIA_A, type: 'image/png' as const, bytes: PNG.slice() }];
const tick = (ms = 25) => new Promise((r) => setTimeout(r, ms));

function memBackend() { return createMemoryCoverBackend(); }

let be: ReturnType<typeof memBackend>;
let prefs: ReturnType<typeof mapStorage>;
let encoded: Uint8Array[];
let encode: (bytes: Uint8Array, type: string) => Promise<CoverThumb | null>;
const setup = () => {
  encoded = [];
  be = memBackend();
  prefs = mapStorage();
  encode = async (bytes) => { encoded.push(bytes.slice()); return { type: 'image/webp', bytes: THUMB.slice() }; };
  __setLibraryCoversRuntime({ backend: be, prefs, broadcast: false, encode: (b, t) => encode(b, t) });
};
beforeEach(setup);
afterEach(() => __setLibraryCoversRuntime(null));

const revOf = async (d: ReturnType<typeof makeDevice>, id: string) => (await d.store.get(id))!.updatedAt;
const bytesOf = async (b: Blob | null) => (b ? new Uint8Array(await b.arrayBuffer()) : null);

describe('library cover previews', () => {
  it('a sealed create yields a locked preview that is encrypted at rest and tied to the entry revision', async () => {
    const d = makeDevice(null);
    await d.ctl.start();
    const s = story();
    expect((await d.ctl.create({ story: s, media: media(), password: PASSWORD, recovery: false })).ok).toBe(true);
    await tick();
    expect(d.ctl.getSnapshot().open).toBeNull();
    const rev = await revOf(d, s.id);
    expect(await bytesOf(await readLibraryCover(s.id, rev))).toEqual(THUMB);
    expect(await readLibraryCover(s.id, rev + 1)).toBeNull();
    expect(encoded).toHaveLength(1);
    expect(encoded[0]).toEqual(PNG);
    const row = be.rows.get(s.id)!;
    expect(JSON.stringify([...row.data])).not.toContain(JSON.stringify([...THUMB.slice(0, 16)]).slice(1, -1));
    expect(row.data.length).toBeGreaterThan(THUMB.length);
    // only the thumbnail and its revision: no title, narrative or file metadata
    expect(Object.keys(row).sort()).toEqual(['data', 'id', 'iv', 'rev', 'src', 'type']);
    expect(await readLibraryCover(s.id, rev)).not.toBeNull();
    be.rows.set(s.id, { ...row, data: row.data.map((x, i) => (i === 0 ? x ^ 1 : x)) });
    expect(await readLibraryCover(s.id, rev)).toBeNull();
  });

  it('is off-limits when disabled, clears on opt-out, and is not resurrected; re-enabling needs a new unlock', async () => {
    const d = makeDevice(null);
    await d.ctl.start();
    const s = story();
    await d.ctl.create({ story: s, media: media(), password: PASSWORD, recovery: false });
    await tick();
    const seen: Array<string | null> = [];
    subscribeLibraryCovers((id) => seen.push(id));
    await setLibraryCoversEnabled(false);
    expect(libraryCoversEnabled()).toBe(false);
    expect(prefs.map.get(COVER_PREF_KEY)).toBe('off');
    expect(be.rows.size).toBe(0);
    expect(be.hasKey()).toBe(false);
    expect(seen).toContain(null);
    expect(await readLibraryCover(s.id, await revOf(d, s.id))).toBeNull();
    expect((await d.ctl.unlock(s.id, PASSWORD)).ok).toBe(true);
    await tick();
    expect(be.rows.size).toBe(0);
    await setLibraryCoversEnabled(true);
    expect(be.rows.size).toBe(0);
    await d.ctl.lock();
    expect((await d.ctl.unlock(s.id, PASSWORD)).ok).toBe(true);
    await tick();
    expect(be.rows.has(s.id)).toBe(true);
  });

  it('fails closed when the preference store is unreadable and never writes plaintext', async () => {
    __setLibraryCoversRuntime({ backend: be, prefs: { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => undefined }, broadcast: false, encode });
    expect(libraryCoversEnabled()).toBe(false);
    await recordLibraryCover('s1', 1, { src: 'x', media: { type: 'image/png', bytes: PNG.slice() } });
    expect(be.rows.size).toBe(0);
    await expect(setLibraryCoversEnabled(false)).rejects.toThrow();
    expect(libraryCoversEnabled()).toBe(false);
  });

  it('does not make old jackets visible after an interrupted opt-out, including after reload', async () => {
    await recordLibraryCover('a', 1, { src: 'first', media: { type: 'image/png', bytes: PNG } });
    const clear = be.clear;
    be.clear = async () => { throw new Error('storage temporarily unavailable'); };
    await expect(setLibraryCoversEnabled(false)).rejects.toThrow();
    __setLibraryCoversRuntime({ backend: be, prefs, broadcast: false, encode });
    await expect(setLibraryCoversEnabled(true)).rejects.toThrow();
    expect(await readLibraryCover('a', 1)).toBeNull();
    be.clear = clear;
    await setLibraryCoversEnabled(true);
    expect(be.rows.size).toBe(0);
    expect(await readLibraryCover('a', 1)).toBeNull();
  });

  it('a text-only save reuses the jacket without reading the full-size reader image again', async () => {
    let reads = 0;
    class CountedImage extends Blob {
      override arrayBuffer() { reads++; return super.arrayBuffer(); }
    }
    const source = { src: 'same', media: new CountedImage([PNG], { type: 'image/png' }) };
    await recordLibraryCover('a', 1, source);
    await recordLibraryCover('a', 2, source);
    expect(reads).toBe(1);
    expect(await bytesOf(await readLibraryCover('a', 2))).toEqual(THUMB);
  });

  it('first ordinary unlock generates for an older story; wrong password never does', async () => {
    await setLibraryCoversEnabled(false);
    const d = makeDevice(null);
    await d.ctl.start();
    const s = story();
    await d.ctl.create({ story: s, media: media(), password: PASSWORD, recovery: false });
    await setLibraryCoversEnabled(true);
    expect(be.rows.size).toBe(0);
    const bad = await d.ctl.unlock(s.id, 'not the right password');
    expect(bad.ok).toBe(false);
    await tick();
    expect(be.rows.size).toBe(0);
    expect(encoded).toHaveLength(0);
    expect((await d.ctl.unlock(s.id, PASSWORD)).ok).toBe(true);
    await tick();
    expect(await bytesOf(await readLibraryCover(s.id, await revOf(d, s.id)))).toEqual(THUMB);
  });

  it('exports the same encrypted backup with or without a jacket and restores no preview from a sealed file', async () => {
    const source = makeDevice(null), dest = makeDevice(null), s = story();
    await source.ctl.start();
    await source.ctl.create({ story: s, media: media(), password: PASSWORD, recovery: false });
    await tick();
    expect(await bytesOf(await readLibraryCover(s.id, await revOf(source, s.id)))).toEqual(THUMB);
    const backup = async () => {
      const r = await source.ctl.exportEncrypted(s.id);
      if (!r.ok) throw new Error(r.message);
      return r.value.blob.text();
    };
    const text = await backup();
    await clearLibraryCovers();
    expect(await backup()).toBe(text);
    await dest.ctl.start();
    expect((await dest.ctl.importEncrypted(text)).ok).toBe(true);
    expect(await readLibraryCover(s.id, await revOf(dest, s.id))).toBeNull();
    expect(be.hasKey()).toBe(false);
    expect((await dest.ctl.unlock(s.id, PASSWORD)).ok).toBe(true);
    await tick();
    expect(await bytesOf(await readLibraryCover(s.id, await revOf(dest, s.id)))).toEqual(THUMB);
  });

  it('save updates replace and remove the cover immediately and an unchanged cover is re-stamped, not re-decoded', async () => {
    const d = makeDevice(null);
    await d.ctl.start();
    const s = story();
    await d.ctl.create({ story: s, media: media(), password: PASSWORD, recovery: false, open: true });
    await tick();
    expect(encoded).toHaveLength(1);
    const epoch = d.ctl.getSnapshot().open!.epoch;
    const open = () => clone(d.ctl.getSnapshot().open!.story);

    d.ctl.update(epoch, { ...open(), premise: 'turn 2' });
    await d.ctl.flush(); await tick();
    expect(encoded).toHaveLength(1);
    expect(await readLibraryCover(s.id, await revOf(d, s.id))).not.toBeNull();

    const other = Uint8Array.from([...PNG, 1, 2, 3]);
    const added = await d.ctl.putMedia(epoch, new File([other], 'b.png', { type: 'image/png' }));
    expect(added.ok).toBe(true);
    const replaced = added.ok ? added.value : '';
    encode = async (bytes) => { encoded.push(bytes.slice()); return { type: 'image/jpeg', bytes: new Uint8Array(THUMB.length).fill(9) }; };
    d.ctl.update(epoch, { ...open(), cover: replaced });
    await d.ctl.flush(); await tick();
    expect(encoded).toHaveLength(2);
    expect(encoded[1]).toEqual(other);
    const r2 = await readLibraryCover(s.id, await revOf(d, s.id));
    expect(r2?.type).toBe('image/jpeg');

    const { cover: _drop, ...rest } = open();
    d.ctl.update(epoch, rest as Story);
    await d.ctl.flush(); await tick();
    expect(be.rows.has(s.id)).toBe(false);
  });

  it('delete and Clear this browser remove previews; a late job cannot resurrect them', async () => {
    const d = makeDevice(null);
    await d.ctl.start();
    const a = story();
    await d.ctl.create({ story: a, media: media(), password: PASSWORD, recovery: false });
    await tick();
    expect(be.rows.has(a.id)).toBe(true);
    expect((await d.ctl.remove(a.id)).ok).toBe(true);
    await tick();
    expect(be.rows.has(a.id)).toBe(false);

    let release: () => void = () => undefined;
    encode = (bytes) => new Promise((res) => { release = () => res({ type: 'image/webp', bytes: THUMB.slice() }); void bytes; });
    const slow = recordLibraryCover('late', 5, { src: 'x', media: { type: 'image/png', bytes: PNG.slice() } });
    await tick();
    await clearLibraryCovers();
    release();
    await slow;
    expect(be.rows.has('late')).toBe(false);
    encode = async () => ({ type: 'image/webp', bytes: THUMB.slice() });

    const b = story();
    await d.ctl.create({ story: b, media: media(), password: PASSWORD, recovery: false });
    await tick();
    expect(be.rows.has(b.id)).toBe(true);
    expect((await d.ctl.clearDevice()).ok).toBe(true);
    expect(be.rows.size).toBe(0);
  });

  it('never writes an older revision over a newer one, and drops a stale thumbnail for a new image that cannot be rendered', async () => {
    await recordLibraryCover('s', 10, { src: 'a', media: { type: 'image/png', bytes: PNG.slice() } });
    await recordLibraryCover('s', 5, { src: 'b', media: { type: 'image/png', bytes: PNG.slice() } });
    expect(be.rows.get('s')?.src).toBe('a');
    expect(be.rows.get('s')?.rev).toBe(10);
    encode = async () => null;
    await recordLibraryCover('s', 11, { src: 'c', media: { type: 'image/png', bytes: PNG.slice() } });
    expect(be.rows.has('s')).toBe(false);
    expect(libraryCoverProblem()).toMatch(/preview/i);
  });

  it('a job already encoding in another tab cannot land after that tab deleted, cleared or opted out and re-enabled', async () => {
    const gate: Array<() => void> = [];
    encode = () => new Promise((res) => { gate.push(() => res({ type: 'image/webp', bytes: THUMB.slice() })); });
    const input = { src: 'x', media: { type: 'image/png', bytes: PNG.slice() } };
    // the "other tab" acts straight on the shared store, so this tab's epochs know nothing about it
    const racers = ['remove', 'clear'] as const;
    for (const how of racers) {
      const job = recordLibraryCover('r', 3, input);
      await tick();
      if (how === 'remove') await be.remove('r'); else await be.clear();
      gate.shift()!();
      await job;
      expect(be.rows.has('r')).toBe(false);
      if (how === 'clear') expect(be.hasKey()).toBe(false);
    }
    // the clearing tab then re-enabled; a pre-clear job must still not land
    const job = recordLibraryCover('r', 4, input);
    await tick();
    await be.clear();
    await setLibraryCoversEnabled(true);
    gate.shift()!();
    await job;
    expect(be.rows.size).toBe(0);
    // a fresh job after the change works
    encode = async () => ({ type: 'image/webp', bytes: THUMB.slice() });
    await recordLibraryCover('r', 5, input);
    expect(be.rows.has('r')).toBe(true);
  });

  it('local delete and opt-out also invalidate through tokens and a key is never created to read', async () => {
    await recordLibraryCover('k', 1, { src: 'x', media: { type: 'image/png', bytes: PNG.slice() } });
    expect(be.hasKey()).toBe(true);
    await removeLibraryCover('k');
    expect(be.rows.has('k')).toBe(false);
    await clearLibraryCovers();
    expect(be.hasKey()).toBe(false);
    expect(await readLibraryCover('k', 1)).toBeNull();
    be.rows.set('k', { id: 'k', rev: 1, src: 'x', type: 'image/webp', iv: new Uint8Array(12), data: new Uint8Array(32) });
    expect(await readLibraryCover('k', 1)).toBeNull();
    expect(be.hasKey()).toBe(false);
  });

  it('the preference stays coherent across tabs: a memory-only opt-out ends once another tab re-enables', async () => {
    const store = new Map<string, string>();
    const flaky = { getItem: (k: string) => store.get(k) ?? null, setItem: () => { throw new Error('quota'); }, removeItem: (k: string) => { store.delete(k); } };
    __setLibraryCoversRuntime({ backend: be, prefs: flaky, broadcast: false, encode });
    await expect(setLibraryCoversEnabled(false)).rejects.toThrow();
    expect(libraryCoversEnabled()).toBe(false);
    const seen: Array<string | null> = [];
    subscribeLibraryCovers((id) => seen.push(id));
    __simulateExternalCoverChange();
    expect(libraryCoversEnabled()).toBe(true);
    expect(seen).toEqual([null]);
    // an external opt-out stays off
    store.set(COVER_PREF_KEY, 'off');
    __simulateExternalCoverChange();
    expect(libraryCoversEnabled()).toBe(false);
  });

  it('records failures once, notifies only on change, and reads never notify', async () => {
    be.update = async () => { throw new Error('idb down'); };
    const seen: Array<string | null> = [];
    subscribeLibraryCovers((id) => seen.push(id));
    const input = { src: 'x', media: { type: 'image/png', bytes: PNG.slice() } };
    await recordLibraryCover('p', 1, input);
    expect(libraryCoverProblem()).toMatch(/could not be saved/);
    const n = seen.length;
    await recordLibraryCover('p', 2, input);
    expect(seen.length).toBe(n);
    await readLibraryCover('p', 2);
    expect(seen.length).toBe(n);
  });

  it('a failing thumbnail or backend never fails the story operations', async () => {
    encode = async () => { throw new Error('codec down'); };
    be.update = async () => { throw new Error('idb down'); };
    const d = makeDevice(null);
    await d.ctl.start();
    const s = story();
    expect((await d.ctl.create({ story: s, media: media(), password: PASSWORD, recovery: false, open: true })).ok).toBe(true);
    const epoch = d.ctl.getSnapshot().open!.epoch;
    d.ctl.update(epoch, { ...clone(d.ctl.getSnapshot().open!.story), premise: 'x' });
    expect((await d.ctl.flush()).ok).toBe(true);
    await tick();
    expect(libraryCoverProblem()).not.toBeNull();
  });
});
