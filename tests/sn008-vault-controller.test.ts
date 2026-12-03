import { describe, expect, it } from 'vitest';
import { hydrateStory } from '../src/core/storage.ts';
import { createVaultController } from '../src/core/vaultController.ts';
import { createMemoryBackend, createVaultStore } from '../src/core/vaultStore.ts';
import { MAX_MEDIA_ITEM_BYTES } from '../src/core/vaultEnvelope.ts';
import { MARKER, MEDIA_A, MEDIA_B, MEDIA_C, PASSWORD, PASSWORD2, PNG, richStory as richRaw } from './sn008-vault-fixtures.ts';
import { makeDevice } from './sn008-vault-harness.ts';
import { remapIds, V2_MEDIA_ID } from './sn015-fixtures.ts';
import type { Story } from '../src/core/types.ts';

const T = 90_000;
// The title is public by design (the vault list shows it), so scans use a marker-free title; the normalizer fills defaults.
const richStory = (): Story => hydrateStory({ ...clone(richRaw()), title: 'Rich story' })!;
const png = () => new File([PNG.slice()], 'a.png', { type: 'image/png' });
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
async function allRecordText(d: ReturnType<typeof makeDevice>) {
  const items = await d.store.list();
  const texts: string[] = [JSON.stringify(items)];
  for (const i of items) texts.push((await d.store.get(i.id))!.envelope);
  texts.push(JSON.stringify([...d.storage.map.entries()]));
  return texts.join('\n');
}
const must = <V,>(r: { ok: boolean; value?: V; message?: string }): V => {
  if (!r.ok) throw new Error(`unexpected failure: ${r.message}`);
  return r.value as V;
};

describe('vault controller core', () => {
  it('create, edit, lock, unlock round-trips identically and stores no readable content', async () => {
    const d = makeDevice(null);
    await d.ctl.start();
    const story = richStory();
    const media = [MEDIA_A, MEDIA_B, MEDIA_C].map((id) => ({ id, type: 'image/png' as const, bytes: PNG.slice() }));
    const c = await d.ctl.create({ story: clone(story), media, password: PASSWORD, recovery: true, open: true });
    expect(c.ok).toBe(true);
    const snap = d.ctl.getSnapshot();
    // images entered the vault under fresh random ids; everything else is identical
    const sealed = remapIds(snap.open?.story, story, [MEDIA_A, MEDIA_B, MEDIA_C]);
    expect(sealed.ids.size).toBe(3);
    expect(snap.open?.story).toEqual(sealed.value);
    expect(must(c).recoveryKey).toBeTruthy();

    const epoch = snap.open!.epoch;
    const edited: Story = { ...clone(snap.open!.story), premise: `edited ${MARKER}`, updatedAt: story.updatedAt + 1 };
    expect(d.ctl.update(epoch, edited).ok).toBe(true);
    expect(d.ctl.getSnapshot().open?.save.state).toBe('unsaved');
    expect((await d.ctl.flush()).ok).toBe(true);
    expect(d.ctl.getSnapshot().open?.save.state).toBe('saved');
    expect((await d.ctl.lock()).ok).toBe(true);
    expect(d.ctl.getSnapshot().open).toBeNull();
    expect(d.ctl.update(epoch, edited).ok).toBe(false);

    expect(await allRecordText(d)).not.toContain(MARKER);
    // A short needle such as "Mara" can occur by chance in base64 ciphertext; a space never does.
    expect(await allRecordText(d)).not.toContain('Mara Quill');

    const bad = await d.ctl.unlock(story.id, 'not the right password');
    expect(bad.ok ? '' : bad.code).toBe('wrong-password');
    expect(d.ctl.getSnapshot().open).toBeNull();
    expect((await d.ctl.unlock(story.id, PASSWORD)).ok).toBe(true);
    const o = d.ctl.getSnapshot().open!;
    expect(o.story).toEqual(edited);
    for (const n of sealed.ids.values()) expect(d.ctl.mediaUrl(n)).toBeTruthy();
    expect(o.story.turns[2]!.snapshot).toEqual(sealed.value.turns[2]!.snapshot);
    expect(o.epoch).not.toBe(epoch);
    expect(d.ctl.update(epoch, edited).ok).toBe(false);
    await d.ctl.lock();

    const wrongRec = await d.ctl.unlock(story.id, 'AAAA-AAAA', 'recovery');
    expect(wrongRec.ok).toBe(false);
    const rec = await d.ctl.unlock(story.id, must(c).recoveryKey!, 'recovery');
    expect(rec.ok).toBe(true);
    await d.ctl.lock();
  }, T);

  it('keeps the last valid record and reports failure on stale, quota and io errors', async () => {
    const d = makeDevice(null);
    await d.ctl.start();
    const story = richStory();
    await d.ctl.create({ story: clone(story), password: PASSWORD, recovery: false, open: true });
    const epoch = d.ctl.getSnapshot().open!.epoch;
    const before = await d.store.get(story.id);

    for (const kind of ['quota', 'io'] as const) {
      d.backend.failNext(kind);
      d.ctl.update(epoch, { ...clone(story), premise: `n-${kind}` });
      const r = await d.ctl.flush();
      expect(r.ok).toBe(false);
      expect(d.ctl.getSnapshot().open?.save.state).toBe('failed');
      expect((await d.store.get(story.id))!.envelope).toBe(before!.envelope);
    }
    // a later flush succeeds because the dirty state was kept
    expect((await d.ctl.flush()).ok).toBe(true);
    expect(d.ctl.getSnapshot().open?.save.state).toBe('saved');
    const after = await d.store.get(story.id);
    expect(after!.envelope).not.toBe(before!.envelope);

    // an external writer advances the record: our save is stale and flags `newer`
    const other = await d.store.get(story.id);
    await d.store.withLock(story.id, () => d.store.put({ ...other!, updatedAt: other!.updatedAt, title: other!.title }, other!.updatedAt));
    d.backend.failNext('stale');
    d.ctl.update(epoch, { ...clone(story), premise: 'stale edit' });
    const stale = await d.ctl.flush();
    expect(stale.ok).toBe(false);
    expect(stale.ok ? '' : stale.code).toBe('stale');
    expect(d.ctl.getSnapshot().open?.newer).toBe(true);
    expect(d.ctl.getSnapshot().open?.save.state).toBe('failed');
    expect((await d.store.get(story.id))!.envelope).toBe(after!.envelope);
    d.ctl.discard();
    expect(d.ctl.getSnapshot().open).toBeNull();
  }, T);

  it('debounces edits and the final state wins; media budget and reference-safe GC', async () => {
    const d = makeDevice(null, { saveDelayMs: 20 });
    await d.ctl.start();
    const story = richStory();
    await d.ctl.create({ story: clone(story), password: PASSWORD, recovery: false, open: true });
    const epoch = d.ctl.getSnapshot().open!.epoch;
    for (let i = 0; i < 5; i++) d.ctl.update(epoch, { ...clone(story), premise: `v${i}` });
    await new Promise((r) => setTimeout(r, 400));
    await d.ctl.flush();
    expect(d.ctl.getSnapshot().open?.save.state).toBe('saved');

    const big = new File([new Uint8Array(MAX_MEDIA_ITEM_BYTES + 1)], 'x.png');
    const tooBig = await d.ctl.putMedia(epoch, big);
    expect(tooBig.ok ? '' : tooBig.code).toBe('too-large');
    const junk = await d.ctl.putMedia(epoch, new File([new Uint8Array([1, 2, 3, 4])], 'x.png'));
    expect(junk.ok ? '' : junk.code).toBe('invalid-media');

    const kept = must(await d.ctl.putMedia(epoch, png()));
    const orphan = must(await d.ctl.putMedia(epoch, png()));
    expect(kept).toMatch(/^[0-9a-f]{16,64}$/);
    expect(d.ctl.mediaUrl(kept) === null || typeof d.ctl.mediaUrl(kept) === 'string').toBe(true);

    // `kept` is referenced only by an old snapshot (undo), `orphan` by nothing
    const s2 = clone(story);
    s2.turns[s2.turns.length - 1]!.snapshot!.cast[1]!.portrait = kept;
    d.ctl.update(epoch, s2);
    expect(must(d.ctl.releaseMedia(epoch, [kept, orphan]))).toBe(1);
    expect((await d.ctl.flush()).ok).toBe(true);
    await d.ctl.lock();
    await d.ctl.unlock(story.id, PASSWORD);
    expect(d.ctl.getSnapshot().open!.story).toEqual(s2);
    // the kept image survived the save, the orphan did not
    const e2 = d.ctl.getSnapshot().open!.epoch;
    expect(must(d.ctl.releaseMedia(e2, [kept]))).toBe(0);
    await d.ctl.lock();
  }, T);

  it('changes the password: old fails, new works, content intact', async () => {
    const d = makeDevice(null);
    await d.ctl.start();
    const story = richStory();
    await d.ctl.create({ story: clone(story), password: PASSWORD, recovery: false, open: true });
    expect((await d.ctl.changePassword('wrong password here', PASSWORD2)).ok).toBe(false);
    const weak = await d.ctl.changePassword(PASSWORD, 'short');
    expect(weak.ok ? '' : weak.code).toBe('weak-password');
    expect((await d.ctl.changePassword(PASSWORD, PASSWORD2)).ok).toBe(true);
    await d.ctl.lock();
    const old = await d.ctl.unlock(story.id, PASSWORD);
    expect(old.ok ? '' : old.code).toBe('wrong-password');
    expect((await d.ctl.unlock(story.id, PASSWORD2)).ok).toBe(true);
    expect(d.ctl.getSnapshot().open!.story).toEqual(story);
    // an edit after a password change still saves against the advanced revision
    d.ctl.update(d.ctl.getSnapshot().open!.epoch, { ...clone(story), premise: 'after change' });
    expect((await d.ctl.flush()).ok).toBe(true);
    await d.ctl.lock();
  }, T);

  it('duplicates and imports with new ids, exports encrypted and imports idempotently', async () => {
    const d = makeDevice(null);
    await d.ctl.start();
    const story = richStory();
    const media = [MEDIA_A, MEDIA_B, MEDIA_C].map((id) => ({ id, type: 'image/png' as const, bytes: PNG.slice() }));
    await d.ctl.create({ story: clone(story), media, password: PASSWORD, recovery: false, open: true });
    const epoch = d.ctl.getSnapshot().open!.epoch;
    const original = remapIds(d.ctl.getSnapshot().open!.story, story, [MEDIA_A, MEDIA_B, MEDIA_C]);
    const dup = must(await d.ctl.duplicate(epoch, 'Copy', PASSWORD2, false));
    expect(dup.id).not.toBe(story.id);
    await d.ctl.lock();
    await d.ctl.unlock(dup.id, PASSWORD2);
    const copy = d.ctl.getSnapshot().open!.story;
    expect(copy.title).toBe('Copy');
    expect(copy.turns[0]!.id).not.toBe(story.turns[0]!.id);
    // the copy's images get their own ids: no id is shared between the two stories
    const copied = remapIds(copy, original.value, original.ids.values());
    expect(copied.ids.size).toBe(original.ids.size);
    expect(copy.cast[1]!.portrait).toMatch(V2_MEDIA_ID);
    expect(copy.cast[1]!.portrait).toBe(copied.ids.get(original.ids.get(MEDIA_A)!));
    for (const n of copied.ids.values()) expect(d.ctl.mediaUrl(n)).toBeTruthy();
    await d.ctl.lock();

    const file = must(await d.ctl.exportEncrypted(story.id));
    const text = await file.blob.text();
    expect(text).not.toContain(MARKER);
    const other = makeDevice(null);
    await other.ctl.start();
    expect(must(await other.ctl.importEncrypted(text)).id).toBe(story.id);
    expect((await other.ctl.importEncrypted(text)).ok).toBe(true);
    const changed = JSON.parse(text);
    changed.envelope.story.title = 'tampered title';
    const clash = await other.ctl.importEncrypted(JSON.stringify(changed));
    expect(clash.ok ? '' : clash.code).toMatch(/exists|invalid-envelope/);
    expect((await other.ctl.importEncrypted('{"not":"a vault"}')).ok).toBe(false);
    await other.ctl.unlock(story.id, PASSWORD);
    // a bundle restored under the same story id keeps its ids
    expect(other.ctl.getSnapshot().open!.story).toEqual(original.value);

    const imp = must(await d.ctl.importStories({ stories: [clone(story)], media: [], password: PASSWORD2, recovery: false }));
    expect(imp.ids).toHaveLength(1);
    expect(imp.ids[0]).not.toBe(story.id);
    expect(await allRecordText(d)).not.toContain(MARKER);
  }, 180_000);

  it('refuses everything that needs crypto outside a secure context', async () => {
    const d = makeDevice(null);
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'isSecureContext');
    Object.defineProperty(globalThis, 'isSecureContext', { value: false, configurable: true });
    try {
      const ctl = createVaultController({ store: createVaultStore(createMemoryBackend()), storage: d.storage, legacyMedia: d.legacy });
      expect(ctl.getSnapshot().secure).toBe(false);
      const r = await ctl.create({ story: richStory(), password: PASSWORD, recovery: false });
      expect(r.ok ? '' : r.code).toBe('insecure-context');
    } finally {
      if (saved) Object.defineProperty(globalThis, 'isSecureContext', saved);
      else delete (globalThis as { isSecureContext?: boolean }).isSecureContext;
    }
  });
});
