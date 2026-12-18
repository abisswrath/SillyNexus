import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createMasterVault,
  MASTER_VAULT_KDF,
  MASTER_VAULT_STORAGE_KEY,
} from '../src/core/masterVault.ts';
import {
  createCharacterLibrary,
  createMemoryCharStore,
  newLibraryCharacter,
  type CharLibraryRemote,
} from '../src/core/characterLibrary.ts';
import { parseEnvelope } from '../src/core/vaultEnvelope.ts';
import type { StorageLike } from '../src/core/storage.ts';
import type { Story } from '../src/core/types.ts';
import { DEFAULT_PROMPTS, defaultPlay } from '../src/core/defaults.ts';
import { defaultRpg, newCharacter } from '../src/core/factory.ts';
import { defaultStorySheets } from '../src/core/sheets.ts';
import { createApp } from '../server/app.ts';

function memStorage(): StorageLike {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => { m.set(k, v); },
    removeItem: (k) => { m.delete(k); },
  };
}

// Valid minimal 1x1 transparent PNG
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
  0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54,
  0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01,
  0x0d, 0x0a, 0x2d, 0xb4,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
  0xae, 0x42, 0x60, 0x82,
]);

function memCharRemote(): { remote: CharLibraryRemote; getRawEnv: () => string | null; mediaCount: () => number } {
  let envelope: string | null = null;
  let updatedAt = 0;
  const blobs = new Map<string, Uint8Array>();
  return {
    getRawEnv: () => envelope,
    mediaCount: () => blobs.size,
    remote: {
      async getEnvelope() {
        if (!envelope) return { status: 404, json: {} };
        return { status: 200, json: { envelope, updatedAt } };
      },
      async putEnvelope(env, base) {
        if (envelope && base !== updatedAt) return { status: 412, json: { updatedAt } };
        const p = parseEnvelope(env);
        if (!p.ok) return { status: 400, json: {} };
        envelope = env;
        updatedAt = p.envelope.story.updatedAt;
        return { status: 200, json: { ok: true, updatedAt } };
      },
      async missingMedia(ids) {
        return { ok: true, missing: ids.filter((id) => !blobs.has(id)) };
      },
      async getMedia(id) {
        return blobs.get(id) ?? null;
      },
      async putMedia(id, bytes) {
        blobs.set(id, new Uint8Array(bytes));
        return true;
      },
    },
  };
}

const stubMvRemote = () => ({
  get: async () => ({ status: 404, json: {} }),
  put: async () => ({ status: 200, json: { ok: true } }),
  del: async () => ({ status: 200, json: { ok: true } }),
});

async function expectUploadedRevision(remote: CharLibraryRemote, revision: number | null) {
  expect(revision).not.toBeNull();
  await expect.poll(async () => (await remote.getEnvelope()).json.updatedAt, { timeout: 5000 }).toBe(revision);
}

describe('Master Vault hardened KDF & Encrypted Character Library', () => {
  it('seals Master Vault with hardened 64 MiB Argon2id parameters (m=65536, t=3, p=1)', async () => {
    const storage = memStorage();
    const mv = createMasterVault({ storage, remote: stubMvRemote() });
    await mv.setup('bruma-cobre-lince-vapor-norte', false);
    const raw = storage.getItem(MASTER_VAULT_STORAGE_KEY);
    expect(raw).toBeTruthy();
    const wrapped = JSON.parse(raw!) as { envelope: string };
    const parsed = parseEnvelope(wrapped.envelope);
    expect(parsed.ok).toBe(true);
    if (parsed.ok && parsed.envelope.version === 2) {
      const pwWrap = parsed.envelope.wraps.find((w) => w.kind === 'password');
      expect(pwWrap?.kdf.alg).toBe('argon2id');
      if (pwWrap && pwWrap.kdf.alg === 'argon2id') {
        expect(pwWrap.kdf.m).toBe(MASTER_VAULT_KDF.m);
        expect(pwWrap.kdf.t).toBe(MASTER_VAULT_KDF.t);
        expect(pwWrap.kdf.p).toBe(MASTER_VAULT_KDF.p);
        expect(pwWrap.kdf.m).toBe(65536);
        expect(pwWrap.kdf.t).toBe(3);
      }
    }
  }, 30_000);

  it('encrypts characters + named sprites, syncs opaque ciphertext, wipes on lock, and re-opens cleanly', async () => {
    const storage = memStorage();
    const mv = createMasterVault({ storage, remote: stubMvRemote() });
    await mv.setup('amber-harbor-velvet-compass', false);

    const localStore = createMemoryCharStore();
    const { remote, getRawEnv, mediaCount } = memCharRemote();
    const lib = createCharacterLibrary({ vault: mv, localStore, remote, storage });

    expect(await lib.ensureUnlocked(true)).toBe(true);
    const stored = await lib.putImage(new Blob([TINY_PNG], { type: 'image/png' }));
    expect(stored.ok).toBe(true);
    if (!stored.ok) return;

    const lyra = newLibraryCharacter({
      name: 'Lyra Vance',
      summary: 'A sharp-tongued arcanist with a hidden heart.',
      role: 'Guild Arcanist',
      description: 'Never betrays {{user}} once trust is earned.',
      foregrounds: [{ label: 'Lyra - smile', media: stored.id }],
    });
    await lib.upsert(lyra);
    expect(lib.getSnapshot().characters).toHaveLength(1);
    expect(lib.getImageBytes(stored.id)?.type).toBe('image/png');

    await expectUploadedRevision(remote, lib.getSnapshot().updatedAt);
    const rawEnv = getRawEnv();
    expect(rawEnv).toBeTruthy();
    expect(rawEnv).not.toContain('Lyra Vance'); // Never plaintext!
    expect(rawEnv).not.toContain('arcanist');
    expect(mediaCount()).toBe(1);

    // Lock Master Vault -> Character Library automatically drops RAM keys and profiles
    mv.lock();
    expect(lib.getSnapshot().unlocked).toBe(false);
    expect(lib.getSnapshot().characters).toHaveLength(0);
    expect(lib.getImageBytes(stored.id)).toBeNull();

    // Unlock Master Vault -> Character Library decrypts cleanly on a fresh store (remote hydration)
    await mv.unlock('amber-harbor-velvet-compass', 'password');
    const lib2 = createCharacterLibrary({ vault: mv, localStore: createMemoryCharStore(), remote, storage });
    expect(await lib2.ensureUnlocked(true)).toBe(true);
    expect(lib2.getSnapshot().characters).toHaveLength(1);
    expect(lib2.getSnapshot().characters[0]!.name).toBe('Lyra Vance');
    expect(lib2.getSnapshot().characters[0]!.foregrounds[0]!.label).toBe('Lyra - smile');
    expect(lib2.getImageBytes(stored.id)?.bytes).toEqual(TINY_PNG);
  });

  it('exports & imports standalone character packages and batch-imports cast + sprites from stories', async () => {
    const storage = memStorage();
    const mv = createMasterVault({ storage, remote: stubMvRemote() });
    await mv.setup('cobalt-lantern-ridge-whisper', false);
    const lib = createCharacterLibrary({ vault: mv, localStore: createMemoryCharStore(), remote: memCharRemote().remote, storage });
    await lib.ensureUnlocked(false);

    // Batch import from a story package with linked sprites
    const story: Story = {
      id: 'story-pack-1',
      title: 'Neon Spire',
      engine: 'api',
      premise: 'Rain over neon towers.',
      prompts: { ...DEFAULT_PROMPTS },
      scene: { time: 'night', scenery: 'harbor' },
      cast: [
        newCharacter({ name: 'Kuro', role: 'Street Runner', portrait: 'med-cover', personality: 'Calm and observant',
          context: { aliases: ['Courier'], fields: [{ label: 'Voice', text: 'Keeps answers short.', mode: 'active' }], rules: { notes: { mode: 'never' } } } }),
        newCharacter({ name: 'You', isPlayer: true, role: 'Investigator' }),
      ],
      turns: [],
      codex: [],
      rpg: defaultRpg(false),
      chapters: [],
      play: defaultPlay(true),
      backgrounds: [],
      foregrounds: [
        { label: 'Kuro - smirk', media: 'med-fg-1', character: 'Kuro' },
        { label: 'Kuro - battle', media: 'med-fg-2', character: 'Kuro' },
      ],
      createdAt: 1000,
      updatedAt: 1000,
    };
    const resolveMedia = async (mid: string) => (['med-cover', 'med-fg-1', 'med-fg-2'].includes(mid) ? { type: 'image/png', bytes: TINY_PNG } : null);
    story.sheets = { ...defaultStorySheets(true), list: [{
      id: 'sh_kuro', castId: story.cast[0]!.id, name: 'Kuro', aliases: ['Runner'], status: 'waiting',
      text: 'Notes:\nSafehouse: lighthouse', send: 'auto', aiUpdates: false, origin: 'user', updatedAt: 1000,
      context: { rules: [{ section: 'Notes', mode: 'never' }] },
    }] };
    const added = await lib.importCastFromStory(story, resolveMedia);
    expect(added.imported).toBe(2);
    const kuro = lib.getSnapshot().characters.find((c) => c.name === 'Kuro')!;
    expect(kuro.foregrounds.map((f) => f.label)).toEqual(['Kuro - smirk', 'Kuro - battle']);
    expect(kuro.cover).toBeTruthy();

    // Importing again merges without creating duplicate characters
    const dup = await lib.importCastFromStory(story, resolveMedia);
    expect(dup.imported).toBe(0);
    expect(lib.getSnapshot().characters).toHaveLength(2);
    const unrelated = newCharacter({ name: 'Kuro', appearance: 'PRIVATE_MARK', context: { rules: { appearance: { mode: 'never' } } } });
    await lib.importCastFromStory({ ...story, cast: [unrelated] }, resolveMedia);
    const kept = lib.getSnapshot().characters.find((c) => c.id === kuro.id)!;
    expect(kept.appearance).not.toContain('PRIVATE_MARK');
    expect(kept.context).toEqual(story.cast[0]!.context);

    // Export standalone character package and re-import into a fresh library
    const pkg = lib.exportPackage(kuro.id);
    expect(pkg).not.toBeNull();
    const pkgFile = new File([pkg!.blob], pkg!.name, { type: 'application/json' });
    const libFresh = createCharacterLibrary({ vault: mv, localStore: createMemoryCharStore(), remote: memCharRemote().remote, storage: memStorage() });
    await libFresh.ensureUnlocked(false);
    const imp = await libFresh.importPackage(pkgFile);
    expect(imp.ok).toBe(true);
    if (imp.ok) {
      expect(imp.character.name).toBe('Kuro');
      expect(imp.character.context).toEqual(story.cast[0]!.context);
      expect(imp.character.sheet).toBe(story.sheets.list[0]!.text);
      expect(imp.character.sheetOptions).toEqual({ aliases: ['Runner'], status: 'waiting', send: 'auto', aiUpdates: false, context: story.sheets.list[0]!.context });
      expect(imp.character.foregrounds).toHaveLength(2);
      expect(imp.character.cover).toBeTruthy();
    }
  });

  it('serves /api/character-library opaque ciphertext & SNM1 media over HTTP isolated from /api/library', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sn-charlib-http-'));
    const server = createApp({ dataDir: dir, distDir: join(dir, 'dist') });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;
    try {
      const storage = memStorage();
      const mv = createMasterVault({ storage, remote: stubMvRemote() });
      await mv.setup('http-char-library-passphrase', false);
      const httpRemote: CharLibraryRemote = {
        async getEnvelope() {
          const r = await fetch(`${base}/api/character-library`);
          return { status: r.status, json: (await r.json()) as Record<string, unknown> };
        },
        async putEnvelope(envelope, b) {
          const r = await fetch(`${base}/api/character-library`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json', origin: base },
            body: JSON.stringify({ envelope, base: b }),
          });
          return { status: r.status, json: (await r.json()) as Record<string, unknown> };
        },
        async missingMedia(ids) {
          const r = await fetch(`${base}/api/character-library/media/missing`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: base },
            body: JSON.stringify({ ids }),
          });
          const j = (await r.json()) as { missing?: string[] };
          return { ok: r.ok, missing: j.missing ?? [] };
        },
        async putMedia(mid, bytes) {
          const r = await fetch(`${base}/api/character-library/media/${mid}`, {
            method: 'PUT',
            headers: { 'content-type': 'application/octet-stream', origin: base },
            body: new Uint8Array(bytes),
          });
          return r.ok;
        },
        async getMedia(mid) {
          const r = await fetch(`${base}/api/character-library/media/${mid}`);
          return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
        },
      };

      const lib = createCharacterLibrary({ vault: mv, localStore: createMemoryCharStore(), remote: httpRemote, storage });
      expect(await lib.ensureUnlocked(true)).toBe(true);
      const img = await lib.putImage(new Blob([TINY_PNG], { type: 'image/png' }));
      expect(img.ok).toBe(true);
      if (!img.ok) return;
      await lib.upsert(newLibraryCharacter({ name: 'Sora', foregrounds: [{ label: 'Sora - calm', media: img.id }] }));
      await expectUploadedRevision(httpRemote, lib.getSnapshot().updatedAt);

      const storyList = (await (await fetch(`${base}/api/library`)).json()) as { stories: unknown[] };
      expect(storyList.stories).toEqual([]);

      const lib2 = createCharacterLibrary({ vault: mv, localStore: createMemoryCharStore(), remote: httpRemote, storage: memStorage() });
      expect(await lib2.ensureUnlocked(true)).toBe(true);
      expect(lib2.getSnapshot().characters.map((c) => c.name)).toEqual(['Sora']);
      expect(lib2.getImageBytes(img.id)?.bytes).toEqual(TINY_PNG);
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
