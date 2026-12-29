import { describe, expect, it } from 'vitest';
import { createLocalStoryController, createMemoryLocalStoryBackend } from '../src/core/localStories.ts';
import { createCharacterLibrary, createMemoryCharStore, newLibraryCharacter } from '../src/core/characterLibrary.ts';
import { createMasterVault } from '../src/core/masterVault.ts';
import { createSampleStory } from './fixtures.ts';
import type { StorageLike } from '../src/core/storage.ts';

function fakeStorage(): StorageLike {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); }, removeItem: (k) => { m.delete(k); } };
}

const PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

describe('optional passwordless local stories', () => {
  it('creates, updates, duplicates, exports and reads back local stories with images without passwords', async () => {
    const backend = createMemoryLocalStoryBackend();
    const ctl = createLocalStoryController({ backend, saveDelayMs: 10 });
    await ctl.start();

    const story = createSampleStory();
    story.title = 'Local Unencrypted Adventure';
    const mediaId = 'a'.repeat(32);
    story.cover = mediaId;
    const created = await ctl.create(story, [{ id: mediaId, type: 'image/png', bytes: PNG_1X1 }], true);
    expect(created.ok).toBe(true);
    expect(ctl.getSnapshot().stories).toHaveLength(1);
    expect(ctl.getSnapshot().open?.story.title).toBe('Local Unencrypted Adventure');

    const epoch = ctl.getSnapshot().open!.epoch;
    expect(ctl.update(epoch, { ...ctl.getSnapshot().open!.story, title: 'Updated Local Story' }).ok).toBe(true);
    expect((await ctl.flush()).ok).toBe(true);
    expect(ctl.getSnapshot().stories[0]?.title).toBe('Updated Local Story');

    const dup = await ctl.duplicate(story.id);
    expect(dup.ok).toBe(true);
    expect(ctl.getSnapshot().stories).toHaveLength(2);

    const mig = await ctl.readForMigration(story.id);
    expect(mig.ok).toBe(true);
    if (mig.ok) {
      expect(mig.value.story.title).toBe('Updated Local Story');
      expect(mig.value.media).toHaveLength(1);
      expect(mig.value.media[0]?.id).toBe(mediaId);
    }

    const exp = await ctl.exportReadable(story.id);
    expect(exp.ok).toBe(true);
    if (exp.ok) {
      const text = await exp.value.blob.text();
      expect(JSON.parse(text).stories[0].title).toBe('Updated Local Story');
    }

    expect((await ctl.remove(story.id)).ok).toBe(true);
    expect(ctl.getSnapshot().open).toBeNull();
    expect(ctl.getSnapshot().stories).toHaveLength(1);
  });

  it('refuses to export a file it could not import again', async () => {
    const backend = createMemoryLocalStoryBackend();
    const ctl = createLocalStoryController({ backend, saveDelayMs: 10 });
    await ctl.start();
    const story = createSampleStory();
    await ctl.create(story, [], false);
    // Only the size is looked at, so an image this big does not have to exist.
    backend.listMedia = async () => [{ id: 'a'.repeat(32), type: 'image/png', bytes: { length: 193 * 1024 * 1024 } as Uint8Array }];
    expect(await ctl.exportReadable(story.id)).toMatchObject({ ok: false, code: 'too-large', message: expect.stringMatching(/256 MB.*Duplicate it/) });
  });
});

describe('Character Library optional local mode + migration into Master Vault', () => {
  it('allows creating characters without Master Vault, then encrypts and migrates them once Master Vault is enabled', async () => {
    const storage = fakeStorage();
    const remoteStub = {
      get: async () => ({ status: 200, json: { ok: true, envelope: null } }),
      put: async () => ({ status: 200, json: { ok: true } }),
      del: async () => ({ status: 200, json: { ok: true } }),
    };
    const mv = createMasterVault({ storage, remote: remoteStub });
    const store = createMemoryCharStore();
    const lib = createCharacterLibrary({ vault: mv, localStore: store, storage });

    expect(await lib.enableLocalMode()).toBe(true);
    expect(lib.getSnapshot().mode).toBe('local');
    expect(lib.getSnapshot().unlocked).toBe(true);

    const img = await lib.putRawImage(PNG_1X1);
    expect(img.ok).toBe(true);
    if (!img.ok) throw Error(img.reason);

    const hero = newLibraryCharacter({ name: 'Kira', role: 'Scout', cover: img.id });
    await lib.upsert(hero);
    expect(lib.getSnapshot().characters).toHaveLength(1);

    // Later, the user sets up a Master Vault: ensureUnlocked migrates plain characters & images into encrypted storage.
    await mv.setup('strong-master-passphrase-1234', false);
    expect(await lib.ensureUnlocked(false)).toBe(true);
    expect(lib.getSnapshot().mode).toBe('encrypted');
    expect(lib.getSnapshot().characters.map((c) => c.name)).toEqual(['Kira']);
    expect(lib.getImageBytes(img.id)?.type).toBe('image/png');
    // Plain unencrypted copy was wiped once migrated.
    expect(await store.getPlain?.()).toBeNull();
    expect(await store.getEnvelope()).not.toBeNull();
  });
});
