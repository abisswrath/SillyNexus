import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hydrateStory } from '../src/core/storage.ts';
import type { Story } from '../src/core/types.ts';
import { createVaultController } from '../src/core/vaultController.ts';
import { createVaultV1, unlockVault } from '../src/core/vaultCrypto.ts';
import { isEnvelopeText, parseEnvelope, serializeEnvelope } from '../src/core/vaultEnvelope.ts';
import { MARKER as OLD_MARKER, richStory as richRaw } from './sn008-vault-fixtures.ts';
import { makeDevice, makeServer, type Device } from './sn008-vault-harness.ts';
import { IMG_MARKER, MARKER, PW, png, V2_MEDIA_ID } from './sn015-fixtures.ts';

const T = 120_000;
const clone = <V,>(v: V): V => JSON.parse(JSON.stringify(v)) as V;
const story = (): Story => hydrateStory({ ...clone(richRaw()), title: 'Media story' })!;
const file = (fill: number, n = 64) => new File([png(n, fill) as Uint8Array<ArrayBuffer>], 'a.png', { type: 'image/png' });
const must = <V,>(r: { ok: boolean; value?: V; message?: string }): V => {
  if (!r.ok) throw new Error(`unexpected failure: ${r.message}`);
  return r.value as V;
};
const idle = async (d: Device) => {
  while (d.ctl.getSnapshot().busy || d.ctl.getSnapshot().sync.state === 'running') await new Promise((r) => setTimeout(r, 5));
};

async function setup(devices = 2) {
  const server = makeServer();
  const ds: Device[] = [];
  for (let i = 0; i < devices; i++) {
    const d = makeDevice(server);
    d.clock.t += i * 200_000_000_000;
    await d.ctl.start();
    d.ctl.setRemote(true);
    await idle(d);
    ds.push(d);
  }
  return { server, ds };
}

async function edit(d: Device, text: string) {
  const o = d.ctl.getSnapshot().open!;
  d.ctl.update(o.epoch, { ...clone(o.story), premise: text });
  expect((await d.ctl.flush()).ok).toBe(true);
}

/** An image survives only while the story references it, so each image is attached to one cast slot. */
function attachTo(s: Story, ids: string[]) {
  const cast = s.turns[s.turns.length - 1]!.snapshot!.cast;
  ids.forEach((id, i) => { cast[i]!.portrait = id; });
}
async function attach(d: Device, ids: string[]) {
  const o = d.ctl.getSnapshot().open!;
  const s = clone(o.story);
  attachTo(s, ids);
  d.ctl.update(o.epoch, s);
  expect((await d.ctl.flush()).ok).toBe(true);
}
const portraits = (s: Story) => s.turns[s.turns.length - 1]!.snapshot!.cast.map((c) => c.portrait);

async function texts(d: Device): Promise<string> {
  const out: string[] = [JSON.stringify([...d.storage.map.entries()])];
  for (const i of await d.store.list()) out.push((await d.store.get(i.id))!.envelope);
  for (const b of await d.store.listBlobs()) {
    const bytes = await d.store.getBlob(b.storyId, b.mediaId);
    if (bytes) out.push(Buffer.from(bytes).toString('latin1'));
  }
  return out.join('\n');
}

describe('vault v2 controller: incremental sync', () => {
  it('uploads only the new image and a small envelope, and a second device opens every image', async () => {
    const { server, ds } = await setup();
    const [a, b] = ds as [Device, Device];
    const s = story();
    must(await a.ctl.create({ story: clone(s), media: [], password: PW, recovery: false, open: true }));
    const epoch = a.ctl.getSnapshot().open!.epoch;
    expect((await a.ctl.sync()).ok).toBe(true);
    const textOnlyLength = server.files()[`${s.id}.json`]!.length;
    const first = must(await a.ctl.putMedia(epoch, file(1, 4000)));
    const second = must(await a.ctl.putMedia(epoch, file(2, 4000)));
    const withImages = clone(s);
    withImages.turns[withImages.turns.length - 1]!.snapshot!.cast[1]!.portrait = first;
    withImages.turns[withImages.turns.length - 1]!.snapshot!.cast[0]!.portrait = second;
    a.ctl.update(epoch, withImages);
    expect((await a.ctl.flush()).ok).toBe(true);
    expect((await a.ctl.sync()).ok).toBe(true);
    expect(server.calls.putMedia).toBe(2);
    expect(server.mediaFiles(s.id).length).toBe(2);

    // a text-only turn uploads no image
    const before = server.calls.putMedia;
    await edit(a, `turn ${MARKER}`);
    expect((await a.ctl.sync()).ok).toBe(true);
    expect(server.calls.putMedia).toBe(before);

    // one more image uploads exactly that blob
    const third = must(await a.ctl.putMedia(a.ctl.getSnapshot().open!.epoch, file(3, 4000)));
    const o = a.ctl.getSnapshot().open!;
    const s3 = clone(o.story);
    s3.turns[s3.turns.length - 1]!.snapshot!.cast[2]!.portrait = third;
    a.ctl.update(o.epoch, s3);
    expect((await a.ctl.flush()).ok).toBe(true);
    server.mediaUploads.length = 0;
    expect((await a.ctl.sync()).ok).toBe(true);
    expect(server.mediaUploads.map((u) => u.mediaId)).toEqual([third]);

    // three 4 kB images add only their index entries to the envelope
    const envText = server.files()[`${s.id}.json`]!;
    expect(envText.length - textOnlyLength).toBeLessThan(3_000);
    expect(envText + Object.values(server.files()).join('')).not.toContain(MARKER);

    expect((await b.ctl.sync()).ok).toBe(true);
    expect((await b.ctl.unlock(s.id, PW)).ok).toBe(true);
    const open = b.ctl.getSnapshot().open!;
    expect(open.brokenMedia ?? []).toEqual([]);
    for (const id of [first, second, third]) expect(b.ctl.mediaUrl(id)).toMatch(/^blob:|^data:/);
    await a.ctl.lock();
    await b.ctl.lock();
    server.cleanup();
  }, T);

  it('retries once when the server reports a missing blob, uploading it', async () => {
    const server = makeServer();
    const real = server.remote.missingMedia!;
    let lied = false;
    server.remote.missingMedia = async (sid, ids) => {
      if (!lied) { lied = true; return { ok: true, missing: [] } as Awaited<ReturnType<typeof real>>; }
      return real(sid, ids);
    };
    const a = makeDevice(server);
    await a.ctl.start();
    a.ctl.setRemote(true);
    await idle(a);
    const s = story();
    must(await a.ctl.create({ story: clone(s), media: [], password: PW, recovery: false, open: true }));
    const id = must(await a.ctl.putMedia(a.ctl.getSnapshot().open!.epoch, file(9, 500)));
    await attach(a, [id]);
    expect((await a.ctl.sync()).ok).toBe(true);
    expect(lied).toBe(true);
    expect(server.mediaFiles(s.id)).toContain(`${id}.bin`);
    server.cleanup();
  }, T);
});

describe('vault v2 controller: migration from v1', () => {
  async function v1Device(withServer: boolean) {
    const server = withServer ? makeServer() : null;
    const d = makeDevice(server);
    await d.ctl.start();
    const s = story();
    // legacy ids are the SHA-256 of the image bytes
    const bytes = png(300, 7);
    const mediaId = createHash('sha256').update(bytes).digest('hex');
    attachTo(s, [mediaId]);
    const text = JSON.stringify(s);
    const { envelope } = await createVaultV1({ id: s.id, title: s.title, createdAt: s.createdAt, updatedAt: s.updatedAt }, text, [{ id: mediaId, type: 'image/png', bytes }], PW, false);
    const envText = serializeEnvelope(envelope);
    must({ ok: (await d.store.put({ id: s.id, title: s.title, updatedAt: s.updatedAt, envelope: envText, journal: 'complete', remnants: [] }, null)).ok } as { ok: boolean });
    await d.ctl.refresh();
    return { server, d, s, mediaId, envText };
  }

  it('converts in place on unlock with fresh ids; the story and image stay readable after relock', async () => {
    const { d, s, mediaId, envText } = await v1Device(false);
    expect(parseEnvelope(envText).ok && (parseEnvelope(envText) as { envelope: { version: number } }).envelope.version).toBe(1);
    expect((await d.ctl.unlock(s.id, 'wrong password here')).ok).toBe(false);
    expect(parseEnvelope((await d.store.get(s.id))!.envelope).ok).toBe(true);
    expect((await d.store.get(s.id))!.envelope).toBe(envText);

    must(await d.ctl.unlock(s.id, PW));
    const rec = await d.store.get(s.id);
    const parsed = parseEnvelope(rec!.envelope);
    expect(parsed.ok && parsed.envelope.version).toBe(2);
    const open = d.ctl.getSnapshot().open!;
    expect(open.story.title).toBe(s.title);
    // the content-hash id is gone: the reference was rewritten to a fresh random id
    const fresh = portraits(open.story)[0]!;
    expect(fresh).toMatch(V2_MEDIA_ID);
    expect(fresh).not.toBe(mediaId);
    expect(parsed.ok && parsed.envelope.version === 2 && parsed.envelope.media).toEqual([fresh]);
    expect(JSON.stringify(open.story)).not.toContain(mediaId);
    expect(rec!.envelope).not.toContain(mediaId);
    expect((await d.store.listBlobs(s.id)).map((b) => b.mediaId)).toEqual([fresh]);
    expect(d.ctl.mediaUrl(fresh)).toBeTruthy();
    expect(d.ctl.mediaUrl(mediaId)).toBeNull();
    await d.ctl.lock();

    must(await d.ctl.unlock(s.id, PW));
    expect(portraits(d.ctl.getSnapshot().open!.story)[0]).toBe(fresh);
    expect(d.ctl.mediaUrl(fresh)).toBeTruthy();
    const all = await texts(d);
    expect(all).not.toContain(IMG_MARKER);
    expect(all).not.toContain(OLD_MARKER);
    await d.ctl.lock();
  }, T);

  it('keeps a v1 backup on the server and syncs the converted story to a second device', async () => {
    const { server, d, s, mediaId, envText } = await v1Device(true);
    server!.write(`${s.id}.json`, envText);
    d.ctl.setRemote(true);
    await idle(d);
    must(await d.ctl.unlock(s.id, PW));
    const fresh = portraits(d.ctl.getSnapshot().open!.story)[0]!;
    expect((await d.ctl.sync()).ok).toBe(true);
    const files = server!.files();
    expect(Object.keys(files)).toContain(`${s.id}.v1-backup.json`);
    expect(files[`${s.id}.v1-backup.json`]).toBe(envText);
    const parsed = parseEnvelope(files[`${s.id}.json`]!);
    expect(parsed.ok && parsed.envelope.version).toBe(2);
    expect(server!.mediaFiles(s.id)).toEqual([`${fresh}.bin`]);
    // nothing the server can see is derived from the image content
    expect(server!.mediaFiles(s.id).join(' ')).not.toContain(mediaId);
    expect(files[`${s.id}.json`]).not.toContain(mediaId);

    const b = makeDevice(server);
    b.clock.t += 200_000_000_000;
    await b.ctl.start();
    b.ctl.setRemote(true);
    await idle(b);
    expect((await b.ctl.sync()).ok).toBe(true);
    must(await b.ctl.unlock(s.id, PW));
    expect(b.ctl.mediaUrl(fresh)).toBeTruthy();
    expect(b.ctl.getSnapshot().open!.brokenMedia ?? []).toEqual([]);
    await d.ctl.lock();
    await b.ctl.lock();
    server!.cleanup();
  }, T);

  it('two tabs unlocking the same v1 story at once never lose an image', async () => {
    const { d, s } = await v1Device(false);
    const tab2 = createVaultController({ store: d.store, storage: d.storage, legacyMedia: d.legacy, saveDelayMs: 5 });
    await tab2.start();
    const [r1, r2] = await Promise.all([d.ctl.unlock(s.id, PW), tab2.unlock(s.id, PW)]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    const rec = parseOk((await d.store.get(s.id))!.envelope);
    expect(rec.version).toBe(2);
    const ids = rec.version === 2 ? rec.media : [];
    expect(ids).toHaveLength(1);
    for (const mid of ids) expect(await d.store.getBlob(s.id, mid)).not.toBeNull();
    for (const c of [d.ctl, tab2]) {
      const o = c.getSnapshot().open!;
      expect(o.brokenMedia ?? []).toEqual([]);
      expect(portraits(o.story)[0]).toBe(ids[0]);
      expect(c.mediaUrl(ids[0]!)).toBeTruthy();
    }
    await d.ctl.lock();
    await tab2.lock();
    // and the story still opens with its image afterwards
    must(await d.ctl.unlock(s.id, PW));
    expect(d.ctl.getSnapshot().open!.brokenMedia ?? []).toEqual([]);
    await d.ctl.lock();
  }, T);

  it('a failed blob write during conversion leaves the v1 record untouched', async () => {
    const { d, s, envText } = await v1Device(false);
    d.backend.failNextBlob('io');
    const r = await d.ctl.unlock(s.id, PW);
    expect(r.ok).toBe(false);
    expect((await d.store.get(s.id))!.envelope).toBe(envText);
    expect(d.ctl.getSnapshot().open).toBeNull();
    // a later attempt succeeds and loses nothing
    must(await d.ctl.unlock(s.id, PW));
    expect(d.ctl.getSnapshot().open!.story.title).toBe(s.title);
    await d.ctl.lock();
  }, T);
});

describe('vault v2 controller: crash points, broken images, conflicts, export', () => {
  it('a blob written without its record is harmless; a record is never written without its blob', async () => {
    const d = makeDevice(null);
    await d.ctl.start();
    const s = story();
    must(await d.ctl.create({ story: clone(s), media: [], password: PW, recovery: false, open: true }));
    const epoch = d.ctl.getSnapshot().open!.epoch;
    const before = await d.store.get(s.id);

    d.backend.failNextBlob('io');
    const bad = await d.ctl.putMedia(epoch, file(5));
    expect(bad.ok).toBe(false);
    expect((await d.store.get(s.id))!.envelope).toBe(before!.envelope);

    d.backend.failNext('io');
    const id = must(await d.ctl.putMedia(epoch, file(6)));
    const o = d.ctl.getSnapshot().open!;
    const s2 = clone(o.story);
    s2.turns[s2.turns.length - 1]!.snapshot!.cast[1]!.portrait = id;
    d.ctl.update(o.epoch, s2);
    d.backend.failNext('io');
    expect((await d.ctl.flush()).ok).toBe(false);
    expect((await d.store.get(s.id))!.envelope).toBe(before!.envelope);
    expect((await d.ctl.flush()).ok).toBe(true);
    const rec = parseEnvelope((await d.store.get(s.id))!.envelope);
    expect(rec.ok && rec.envelope.version === 2 && rec.envelope.media).toContain(id);
    for (const mid of rec.ok && rec.envelope.version === 2 ? rec.envelope.media : []) {
      expect(await d.store.getBlob(s.id, mid)).not.toBeNull();
    }
    await d.ctl.lock();
  }, T);

  it('names the server reason when sync fails on the image storage limit', async () => {
    const server = makeServer(undefined, { maxMediaBytes: 100 });
    const d = makeDevice(server);
    await d.ctl.start();
    d.ctl.setRemote(true);
    await idle(d);
    const s = story();
    must(await d.ctl.create({ story: clone(s), media: [], password: PW, recovery: false, open: true }));
    const img = must(await d.ctl.putMedia(d.ctl.getSnapshot().open!.epoch, file(5)));
    await attach(d, [img]);
    await idle(d);
    expect((await d.ctl.sync()).ok).toBe(false);
    expect(d.ctl.getSnapshot().sync).toMatchObject({ state: 'failed', message: 'Some stories could not be synced. This story has reached the server media limit.' });
    await d.ctl.lock();
    server.cleanup();
  }, T);

  it('opens a story whose image blob is missing, reporting only that image', async () => {
    const d = makeDevice(null);
    await d.ctl.start();
    const s = story();
    must(await d.ctl.create({ story: clone(s), media: [], password: PW, recovery: false, open: true }));
    const epoch = d.ctl.getSnapshot().open!.epoch;
    const good = must(await d.ctl.putMedia(epoch, file(1)));
    const lost = must(await d.ctl.putMedia(epoch, file(2)));
    await attach(d, [good, lost]);
    await d.ctl.lock();
    await d.store.deleteBlobs(s.id, [lost]);
    must(await d.ctl.unlock(s.id, PW));
    const open = d.ctl.getSnapshot().open!;
    expect(open.brokenMedia).toEqual([lost]);
    expect(d.ctl.mediaUrl(good)).toBeTruthy();
    expect(d.ctl.mediaUrl(lost)).toBeNull();
    await d.ctl.lock();
  }, T);

  it('keep-separate re-seals every image of a conflict copy under the new story id', async () => {
    const { server, ds } = await setup();
    const [a, b] = ds as [Device, Device];
    const s = story();
    must(await a.ctl.create({ story: clone(s), media: [], password: PW, recovery: false, open: true }));
    const img = must(await a.ctl.putMedia(a.ctl.getSnapshot().open!.epoch, file(4, 800)));
        await attach(a, [img]);
    await a.ctl.sync();
    await b.ctl.sync();
    await b.ctl.unlock(s.id, PW);
    await edit(a, 'from a');
    await edit(b, 'from b');
    await a.ctl.sync();
    await b.ctl.sync();
    await b.ctl.refresh();
    const conflict = b.ctl.getSnapshot().conflicts[0];
    expect(conflict).toBeTruthy();
    const kept = must(await b.ctl.resolveConflict(conflict!.name, 'keep-separate', PW));
    expect(kept.id).not.toBe(s.id);
    await b.ctl.lock();
    must(await b.ctl.unlock(kept.id!, PW));
    expect(b.ctl.getSnapshot().open!.brokenMedia ?? []).toEqual([]);
    // the separate story's image has its own id, not shared with the original
    const keptImg = portraits(b.ctl.getSnapshot().open!.story)[0]!;
    expect(keptImg).toMatch(V2_MEDIA_ID);
    expect(keptImg).not.toBe(img);
    expect(b.ctl.mediaUrl(keptImg)).toBeTruthy();
    const keptRec = parseOk((await b.store.get(kept.id!))!.envelope);
    expect(keptRec.version === 2 && keptRec.media).toEqual([keptImg]);
    await a.ctl.lock();
    await b.ctl.lock();
    server.cleanup();
  }, T);

  it('exports a v2 bundle and re-imports it; v1 envelope files still import', async () => {
    const d = makeDevice(null);
    await d.ctl.start();
    const s = story();
    must(await d.ctl.create({ story: clone(s), media: [], password: PW, recovery: false, open: true }));
    const img = must(await d.ctl.putMedia(d.ctl.getSnapshot().open!.epoch, file(8, 900)));
        await attach(d, [img]);
    await d.ctl.lock();

    const exp = must(await d.ctl.exportEncrypted(s.id));
    const text = await exp.blob.text();
    expect(isEnvelopeText(text)).toBe(true);
    expect(text).not.toContain(IMG_MARKER);

    const other = makeDevice(null);
    await other.ctl.start();
    const imported = must(await other.ctl.importEncrypted(text));
    must(await other.ctl.unlock(imported.id, PW));
    // restored under the same story id: ids are kept
    expect(other.ctl.mediaUrl(img)).toBeTruthy();
    await other.ctl.lock();

    // v1 file from the previous release
    const oldStory = { ...clone(s), id: 'old_story' };
    attachTo(oldStory, ['bbbbbbbbbbbbbbbb']);
    const { envelope } = await createVaultV1({ id: 'old_story', title: 'Old', createdAt: 1, updatedAt: 2 }, JSON.stringify(oldStory), [{ id: 'bbbbbbbbbbbbbbbb', type: 'image/png', bytes: png(50, 3) }], PW, false);
    const v1 = must(await other.ctl.importEncrypted(serializeEnvelope(envelope)));
    must(await other.ctl.unlock(v1.id, PW));
    const v1Img = portraits(other.ctl.getSnapshot().open!.story)[0]!;
    expect(v1Img).toMatch(V2_MEDIA_ID);
    expect(other.ctl.mediaUrl(v1Img)).toBeTruthy();
    expect(other.ctl.mediaUrl('bbbbbbbbbbbbbbbb')).toBeNull();
    await other.ctl.lock();
    const u = await unlockVault(parseOk(await other.store.get(v1.id).then((r) => r!.envelope)), PW);
    expect(u.version).toBe(2);
  }, T);

  it('two tabs importing the same bundle at once both succeed and keep every image', async () => {
    const d = makeDevice(null);
    await d.ctl.start();
    const s = story();
    must(await d.ctl.create({ story: clone(s), media: [], password: PW, recovery: false, open: true }));
    const ep = d.ctl.getSnapshot().open!.epoch;
    const ids = [must(await d.ctl.putMedia(ep, file(1, 900))), must(await d.ctl.putMedia(ep, file(2, 900)))];
    await attach(d, ids);
    await d.ctl.lock();
    const text = await must(await d.ctl.exportEncrypted(s.id)).blob.text();

    const other = makeDevice(null);
    await other.ctl.start();
    const tab2 = createVaultController({ store: other.store, storage: other.storage, legacyMedia: other.legacy, saveDelayMs: 5 });
    await tab2.start();
    const [r1, r2] = await Promise.all([other.ctl.importEncrypted(text), tab2.importEncrypted(text)]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect((await other.store.listBlobs(s.id)).map((b) => b.mediaId).sort()).toEqual([...ids].sort());
    must(await other.ctl.unlock(s.id, PW));
    expect(other.ctl.getSnapshot().open!.brokenMedia ?? []).toEqual([]);
    for (const id of ids) expect(other.ctl.mediaUrl(id)).toBeTruthy();
    await other.ctl.lock();
  }, T);

  it('refuses an export when an image is unavailable instead of writing a partial bundle', async () => {
    const d = makeDevice(null);
    await d.ctl.start();
    const s = story();
    must(await d.ctl.create({ story: clone(s), media: [], password: PW, recovery: false, open: true }));
    const id = must(await d.ctl.putMedia(d.ctl.getSnapshot().open!.epoch, file(8)));
        await attach(d, [id]);
    await d.ctl.lock();
    await d.store.deleteBlobs(s.id, [id]);
    const r = await d.ctl.exportEncrypted(s.id);
    expect(r.ok).toBe(false);
    // Nor one it could not import again. Only the size is looked at.
    d.store.getBlob = async () => ({ length: 193 * 1024 * 1024 }) as Uint8Array;
    expect(await d.ctl.exportEncrypted(s.id)).toMatchObject({ ok: false, code: 'too-large' });
  }, T);
});

function parseOk(text: string) {
  const p = parseEnvelope(text);
  if (!p.ok) throw new Error(p.message);
  return p.envelope;
}
