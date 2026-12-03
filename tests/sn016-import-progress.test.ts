import { describe, expect, it } from 'vitest';
import { hydrateStory } from '../src/core/storage.ts';
import { readStoryPackage, type PackageProgress } from '../src/core/storyPackage.ts';
import { crc32 } from '../src/core/zipReader.ts';
import type { ImportProgress } from '../src/core/vaultTypes.ts';
import { MARKER, MEDIA_A, MEDIA_B, MEDIA_C, PASSWORD, PNG, richStory as richRaw } from './sn008-vault-fixtures.ts';
import { makeDevice, makeServer } from './sn008-vault-harness.ts';
import type { Story } from '../src/core/types.ts';

const clone = <V,>(v: V): V => JSON.parse(JSON.stringify(v)) as V;
const story = (): Story => hydrateStory({ ...clone(richRaw()), title: 'Progress story' })!;
const media = () => [MEDIA_A, MEDIA_B, MEDIA_C].map((id) => ({ id, type: 'image/png', data: Buffer.from(PNG).toString('base64') }));
const must = <V,>(r: { ok: boolean; value?: V; message?: string }): V => {
  if (!r.ok) throw new Error(`unexpected failure: ${r.message}`);
  return r.value as V;
};
const idle = async (d: ReturnType<typeof makeDevice>) => {
  while (d.ctl.getSnapshot().busy || d.ctl.getSnapshot().sync.state === 'running') await new Promise((r) => setTimeout(r, 5));
};

const enc = new TextEncoder();
const u16 = (n: number) => [n & 255, (n >> 8) & 255];
const u32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
function zip(entries: Array<{ name: string; data: Uint8Array }>): Blob {
  const parts: number[] = [];
  const central: number[] = [];
  for (const e of entries) {
    const nameB = [...enc.encode(e.name)];
    const crc = crc32(e.data);
    const offset = parts.length;
    parts.push(...u32(0x04034b50), ...u16(20), ...u16(0x800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(e.data.length), ...u32(e.data.length), ...u16(nameB.length), ...u16(0), ...nameB, ...e.data);
    central.push(...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(e.data.length), ...u32(e.data.length), ...u16(nameB.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset), ...nameB);
  }
  const cd = parts.length;
  parts.push(...central, ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length), ...u32(central.length), ...u32(cd), ...u16(0));
  return new Blob([new Uint8Array(parts)]);
}

describe('SN-016 package read progress', () => {
  it('reports phases in order and one link per image slot', async () => {
    const manifest = { format: 'sillynexus.story', version: 2, story: { title: 'Pkg', premise: 'P', cast: [{ name: 'Ann', cover: 'covers/ann.png' }], backgrounds: [{ label: 'Quay', image: 'bg/quay.png' }], foregrounds: [{ label: 'Ann smiles', image: 'fg/ann.png', character: 'Ann' }] } };
    const png = new Uint8Array(PNG);
    const blob = zip([{ name: 'story.json', data: enc.encode(JSON.stringify(manifest)) }, ...['covers/ann.png', 'bg/quay.png', 'fg/ann.png'].map((name) => ({ name, data: png }))]);
    const events: PackageProgress[] = [];
    const r = await readStoryPackage(blob, { codec: { size: async () => ({ width: 160, height: 200 }), encodeWebp: async () => null }, onProgress: (e) => events.push(e) });
    expect(r.ok).toBe(true);
    const phases = events.map((e) => e.phase).filter((p, i, a) => a[i - 1] !== p);
    expect(phases).toEqual(['opening', 'manifest', 'validate', 'images', 'link']);
    const last = events.filter((e) => e.phase === 'images').at(-1)!;
    expect(last.done).toBe(3);
    expect(last.total).toBe(3);
    expect(events.at(-1)).toMatchObject({ phase: 'link', done: 3, total: 3 });
    if (!r.ok) return;
    expect(r.links.map((l) => [l.kind, l.path, l.status])).toEqual([
      ['character', 'covers/ann.png', 'ok'], ['background', 'bg/quay.png', 'ok'], ['foreground', 'fg/ann.png', 'ok'],
    ]);
    expect(r.links.map((l) => l.slot)).toEqual(['Cover · Ann', 'Background · Quay', 'Foreground · Ann smiles (Ann)']);
  });
});

describe('SN-016 import progress', () => {
  it('signed in: emits ordered steps, counts images, uploads and confirms', async () => {
    const server = makeServer();
    const d = makeDevice(server);
    await d.ctl.start();
    d.ctl.setRemote(true);
    await idle(d);
    const events: ImportProgress[] = [];
    const v = must(await d.ctl.importStories({ stories: [story()], media: media(), password: PASSWORD, recovery: false }, { onProgress: (e) => events.push(e) }));
    const done = events.filter((e) => e.status === 'done').map((e) => e.step);
    expect(done).toEqual(['encrypt', 'save-images', 'verify', 'save-story', 'upload', 'confirm']);
    const o = v.outcomes![0]!;
    expect(o.verified).toBe(true);
    expect(o.upload).toBe('done');
    expect(o.images).toBe(3);
    expect(server.mediaUploads.length).toBe(3);
    const puts = server.calls.putMedia;
    const storyPuts = server.calls.putStory;
    expect(storyPuts).toBeGreaterThan(0);
    await d.ctl.sync();
    expect(server.calls.putMedia).toBe(puts);
    expect(server.calls.putStory).toBe(storyPuts);
    expect(JSON.stringify(events)).not.toContain(MARKER);
  }, 120_000);

  it('signed out: skips upload and confirm with one event', async () => {
    const d = makeDevice(null);
    await d.ctl.start();
    const events: ImportProgress[] = [];
    const v = must(await d.ctl.importStories({ stories: [story()], media: media(), password: PASSWORD, recovery: false }, { onProgress: (e) => events.push(e) }));
    expect(events.some((e) => e.step === 'upload' && e.status === 'skipped')).toBe(true);
    expect(events.some((e) => e.step === 'confirm')).toBe(false);
    expect(v.outcomes![0]!.upload).toBe('signed-out');
  }, 120_000);

  it('a corrupt saved image fails verification and commits nothing', async () => {
    const d = makeDevice(null);
    await d.ctl.start();
    const real = d.store.getBlob.bind(d.store);
    d.store.getBlob = async (id: string, m: string) => { const b = await real(id, m); return b ? b.map((x) => x ^ 0xff) : b; };
    const events: ImportProgress[] = [];
    const r = await d.ctl.importStories({ stories: [story()], media: media(), password: PASSWORD, recovery: false }, { onProgress: (e) => events.push(e) });
    expect(r.ok).toBe(false);
    expect(events.some((e) => e.step === 'verify' && e.status === 'failed')).toBe(true);
    expect((await d.store.list()).length).toBe(0);
    expect(await d.store.listBlobs()).toEqual([]);
  }, 120_000);

  it('an upload failure keeps the story locally and warns', async () => {
    const server = makeServer(undefined, { maxMediaBytes: 4 });
    const d = makeDevice(server);
    await d.ctl.start();
    d.ctl.setRemote(true);
    await idle(d);
    const events: ImportProgress[] = [];
    const v = must(await d.ctl.importStories({ stories: [story()], media: media(), password: PASSWORD, recovery: false }, { onProgress: (e) => events.push(e) }));
    expect(events.some((e) => e.status === 'warning')).toBe(true);
    expect(v.outcomes![0]!.upload).toBe('warning');
    expect(v.outcomes![0]!.message).toBe('This story has reached the server media limit.');
    const warned = events.find((e) => e.status === 'warning');
    expect(warned && 'message' in warned ? warned.message : undefined).toBe('This story has reached the server media limit.');
    expect(d.ctl.getSnapshot().library.some((e) => e.id === v.ids[0])).toBe(true);
  }, 120_000);
});


