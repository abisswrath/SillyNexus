import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync, rmSync, utimesSync } from 'node:fs';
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
  LIBRARY_OF_ANOTHER_VAULT,
  MAX_LIBRARY_CHARACTERS,
  newLibraryCharacter,
  type CharacterLibraryController,
  type CharLibraryRemote,
  type LibraryCharacter,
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
      async deleteEnvelope() {
        envelope = null;
        return { status: 200 };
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
        async deleteEnvelope(b) {
          return fetch(`${base}/api/character-library`, { method: 'DELETE', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ base: b }) });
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

describe('one Character Library on several devices', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const f of cleanups.splice(0)) f();
  });

  /** A real server that answers the page's own addresses. Addresses that contain `down` do not get through. */
  async function sharedServer() {
    const dir = mkdtempSync(join(tmpdir(), 'sn-charlib-sync-'));
    const server = createApp({ dataDir: dir });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const net: { dir: string; down: string | null } = { dir, down: null };
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
      if (net.down !== null && path.includes(net.down)) throw new TypeError('fetch failed');
      const headers = new Headers(init.headers);
      headers.set('origin', base);
      return real(base + path, { ...init, headers });
    });
    cleanups.push(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });
    return net;
  }
  /** A browser without a Master Vault. */
  const device = (localStore = createMemoryCharStore(), storage = memStorage()) =>
    createCharacterLibrary({ vault: createMasterVault({ storage, remote: stubMvRemote() }), localStore, storage });
  const names = (lib: CharacterLibraryController) => lib.getSnapshot().characters.map((c) => c.name).sort();
  const onServer = async () => (await (await fetch('/api/plain-characters')).json() as { data: { characters: LibraryCharacter[] } | null }).data?.characters.map((c) => c.name).sort();
  /** The page asks the server when Characters is opened, and sends its changes in the background. */
  const visit = async (lib: CharacterLibraryController) => { expect(await lib.ensureUnlocked(true)).toBe(true); await lib.sync(); };
  const save = async (lib: CharacterLibraryController, char: Partial<LibraryCharacter>) => {
    // Two devices never save in the same millisecond, so the tests do not either.
    await new Promise((r) => setTimeout(r, 3));
    await lib.upsert(newLibraryCharacter(char));
    await lib.sync();
  };
  const PW = 'bruma-cobre-lince-vapor-norte';
  /** A browser that can have a Master Vault. */
  const sealed = (localStore = createMemoryCharStore(), storage = memStorage()) => {
    const vault = createMasterVault({ storage });
    return { vault, localStore, storage, lib: createCharacterLibrary({ vault, localStore, storage }) };
  };
  const face = (n: number) => new Uint8Array([...TINY_PNG, n]);
  const withImage = async (lib: CharacterLibraryController, name: string, n: number) => {
    const img = await lib.putRawImage(face(n));
    if (!img.ok) throw new Error(img.reason);
    await save(lib, { name, cover: img.id });
  };
  const covers = (lib: CharacterLibraryController) => Object.fromEntries(lib.getSnapshot().characters.map((c) => [c.name, lib.getImageBytes(c.cover ?? '')?.bytes.at(-1)]));

  it('keeps what every device added and edited, and what one deleted stays deleted', async () => {
    await sharedServer();
    const pc = device(), phone = device();
    await visit(pc);
    for (const name of ['Kira', 'Oren', 'Mara']) await save(pc, { name });
    await visit(phone);
    expect(names(phone)).toEqual(['Kira', 'Mara', 'Oren']);

    // The PC keeps its page open and hears nothing of this.
    await save(phone, { name: 'Made on the phone' });
    await phone.remove(phone.getSnapshot().characters.find((c) => c.name === 'Oren')!.id);
    await phone.sync();
    const mara = pc.getSnapshot().characters.find((c) => c.name === 'Mara')!;
    await save(pc, { ...mara, role: 'Smuggler' });
    await save(pc, { name: 'Made on the PC' });
    const all = ['Kira', 'Made on the PC', 'Made on the phone', 'Mara'];
    expect(names(pc)).toEqual(all);
    expect(await onServer()).toEqual(all);
    await visit(phone);
    expect(names(phone)).toEqual(all);
    expect(phone.getSnapshot().characters.find((c) => c.name === 'Mara')?.role).toBe('Smuggler');
  });

  it('never lets the empty library of a new device replace the stored one', async () => {
    await sharedServer();
    const pc = device();
    await visit(pc);
    for (const name of ['Kira', 'Oren']) await save(pc, { name });

    // The Cast panel of a story opens the library without asking the server.
    const phone = device();
    await phone.enableLocalMode();
    await visit(phone);
    expect(names(phone)).toEqual(['Kira', 'Oren']);
    await save(phone, { name: 'New hero' });

    // Earlier versions stored the empty library with the date of that moment.
    const store = createMemoryCharStore();
    await store.putPlain!({ characters: [], mediaIndex: [], updatedAt: Date.now() + 60_000 });
    const tablet = device(store);
    await visit(tablet);
    expect(names(tablet)).toEqual(['Kira', 'New hero', 'Oren']);

    // A page left open across the update still sends a library without saying which one it continues.
    const old = await fetch('/api/plain-characters', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ characters: [], mediaIndex: [], updatedAt: Date.now() + 120_000 }),
    });
    expect(old.status).toBe(412);
    await visit(pc);
    expect(names(pc)).toEqual(['Kira', 'New hero', 'Oren']);
  });

  it('keeps an image on the server that one device could not download', async () => {
    const net = await sharedServer();
    const pcStore = createMemoryCharStore(), pc = device(pcStore);
    await visit(pc);
    const sprite = await pc.putRawImage(TINY_PNG);
    if (!sprite.ok) throw new Error(sprite.reason);
    await save(pc, { name: 'Kira', foregrounds: [{ label: 'smile', media: sprite.id }] });
    const media = join(net.dir, 'plain-characters', 'media'), old = new Date(Date.now() - 3_600_000);
    for (const f of readdirSync(media)) utimesSync(join(media, f), old, old);

    const phone = device();
    net.down = sprite.id;
    await visit(phone);
    net.down = null;
    await save(phone, { ...phone.getSnapshot().characters[0]!, name: 'Kira Vale' });
    expect(readdirSync(media)).toHaveLength(1);
    await visit(phone);
    expect(phone.getImageBytes(sprite.id)?.bytes).toEqual(TINY_PNG);
  });

  it('says that changes are only on this device until the server has them', async () => {
    const net = await sharedServer();
    const store = createMemoryCharStore(), lib = device(store);
    await visit(lib);
    expect(lib.getSnapshot().unsynced).toBe(false);
    net.down = '/api/plain-characters';
    await save(lib, { name: 'Kira' });
    expect(lib.getSnapshot().unsynced).toBe(true);
    net.down = null;
    expect(await onServer()).toBeUndefined();

    const nextVisit = device(store);
    await visit(nextVisit);
    expect(nextVisit.getSnapshot().unsynced).toBe(false);
    expect(await onServer()).toEqual(['Kira']);
  });

  it('merges an encrypted library that was started before the server was asked, with its images', async () => {
    await sharedServer();
    const pc = sealed();
    await pc.vault.setup(PW, false);
    await visit(pc.lib);
    await withImage(pc.lib, 'Kira', 1);
    await pc.vault.sync();

    const phone = sealed();
    await phone.vault.sync();
    await phone.vault.unlock(PW, 'password');
    expect(await phone.lib.ensureUnlocked(false)).toBe(true);
    await withImage(phone.lib, 'Made on the phone', 2);
    await visit(phone.lib);
    const all = { Kira: 1, 'Made on the phone': 2 };
    expect(covers(phone.lib)).toEqual(all);
    expect(phone.lib.getSnapshot().unsynced).toBe(false);

    // Both see everything after a reload, and what the PC adds with its page open does not undo it.
    await withImage(pc.lib, 'Made on the PC', 3);
    for (const d of [pc, phone]) {
      const again = sealed(d.localStore, d.storage);
      await again.vault.unlock(PW, 'password');
      await visit(again.lib);
      expect(covers(again.lib)).toEqual({ ...all, 'Made on the PC': 3 });
    }
  }, 60_000);

  it('keeps the characters when the Master Vault is disabled, and a new vault takes them in', async () => {
    const net = await sharedServer();
    const stored = async () => (await (await fetch('/api/character-library')).json() as { envelope: string | null; updatedAt: number | null });
    const pc = sealed(), phone = sealed(), tablet = sealed();
    await pc.vault.setup(PW, false);
    await visit(pc.lib);
    await withImage(pc.lib, 'Kira', 1);
    for (const { lib, vault } of [phone, tablet]) {
      await pc.vault.sync();
      await vault.sync();
      await vault.unlock(PW, 'password');
      await visit(lib);
    }
    // The PC has its page open and hears nothing of this one.
    await withImage(phone.lib, 'Made on the phone', 2);

    net.down = '/api/';
    await expect(pc.lib.leaveVault(true)).rejects.toThrow('Your server did not answer');
    net.down = null;
    // The server takes the characters, but the encrypted copy cannot be removed.
    const { fetch: line } = globalThis;
    vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => (init.method === 'DELETE' ? new Response('{}', { status: 412 }) : line(path, init)));
    await expect(pc.lib.leaveVault(true)).rejects.toThrow('changed on another device');
    vi.stubGlobal('fetch', line);
    const all = { Kira: 1, 'Made on the phone': 2 };
    expect(pc.lib.getSnapshot().mode).toBe('encrypted');
    expect(covers(pc.lib)).toEqual(all);
    expect((await stored()).envelope).not.toBeNull();

    await pc.lib.leaveVault(true);
    // The page asks for the library again before the vault is gone.
    await pc.lib.ensureUnlocked(true);
    pc.vault.removeVault();
    await pc.vault.sync();
    expect((await stored()).envelope).toBeNull();
    await phone.vault.sync();
    for (const { lib } of [pc, phone]) {
      await visit(lib);
      expect(lib.getSnapshot().mode).toBe('local');
      expect(covers(lib)).toEqual(all);
    }

    // The phone and the tablet still hold the copy of the vault that is gone.
    await pc.vault.setup(PW, false);
    for (const { lib, vault } of [phone, pc, tablet]) {
      await pc.vault.sync();
      await vault.sync();
      await vault.unlock(PW, 'password');
      await visit(lib);
      expect(lib.getSnapshot().mode).toBe('encrypted');
      expect(covers(lib)).toEqual(all);
    }
  }, 60_000);

  it('starts again when the encrypted library belongs to a vault that is gone', async () => {
    await sharedServer();
    const old = sealed();
    await old.vault.setup(PW, false);
    await visit(old.lib);
    await save(old.lib, { name: 'Lost with the old vault' });
    // Before 0.22.0 the vault was removed without looking at the characters.
    old.vault.removeVault();
    await old.vault.sync();
    await visit(old.lib);
    await save(old.lib, { name: 'Kira' });

    const { lib, vault } = sealed();
    await vault.setup(PW, false);
    expect(await lib.ensureUnlocked(true)).toBe(false);
    expect(lib.getSnapshot().error).toBe(LIBRARY_OF_ANOTHER_VAULT);
    expect(await lib.startOver(true)).toBe(true);
    await lib.sync();
    expect(names(lib)).toEqual(['Kira']);
    expect(lib.getSnapshot()).toMatchObject({ mode: 'encrypted', error: null, unsynced: false });
  }, 60_000);
});

describe('a Character Library that never drops anything quietly', () => {
  const device = (localStore = createMemoryCharStore(), storage = memStorage()) =>
    createCharacterLibrary({ vault: createMasterVault({ storage, remote: stubMvRemote() }), localStore, storage });
  const story = (...cast: Story['cast']): Story => ({
    id: 's_1', title: 'Neon Spire', engine: 'api', premise: 'Rain.', prompts: { ...DEFAULT_PROMPTS }, scene: { time: 'night', scenery: 'harbor' },
    cast, turns: [], codex: [], rpg: defaultRpg(false), chapters: [], play: defaultPlay(true), backgrounds: [], foregrounds: [], createdAt: 1, updatedAt: 1,
  });
  const image = async () => ({ type: 'image/png', bytes: TINY_PNG });
  const shown = (lib: CharacterLibraryController) => lib.getSnapshot().characters.map((c) => `${c.name}: ${c.description}`).sort();

  it('opens and saves a large library whole: every character, long text and image', async () => {
    const localStore = createMemoryCharStore();
    const id = (n: number) => n.toString(16).padStart(32, '0');
    const long = 'x'.repeat(30_000);
    const many = Array.from({ length: 260 }, (_, n) => newLibraryCharacter({ name: `Nº ${n}` }));
    many.push(newLibraryCharacter({ name: 'Last', appearance: long, personality: long, notes: long, description: long,
      foregrounds: Array.from({ length: 100 }, (_, n) => ({ label: `pose ${n}`, media: id(n) })) }));
    await localStore.putPlain!({ characters: many, mediaIndex: [], updatedAt: 1 });

    const lib = device(localStore);
    await lib.enableLocalMode();
    await lib.upsert(newLibraryCharacter({ name: 'New' }));
    const again = device(localStore);
    await again.enableLocalMode();
    const { characters } = again.getSnapshot();
    expect(characters).toHaveLength(262);
    const last = characters.find((c) => c.name === 'Last')!;
    expect([last.appearance, last.personality, last.notes, last.description]).toEqual([long, long, long, long]);
    expect(last.foregrounds).toHaveLength(100);
  });

  it('refuses a new character when it is full, says so and keeps the ones it has', async () => {
    const localStore = createMemoryCharStore();
    await localStore.putPlain!({ characters: Array.from({ length: MAX_LIBRARY_CHARACTERS }, (_, n) => newLibraryCharacter({ name: `Nº ${n}` })), mediaIndex: [], updatedAt: 1 });
    const lib = device(localStore);
    await lib.enableLocalMode();
    await expect(lib.upsert(newLibraryCharacter({ name: 'One more' }))).rejects.toThrow(/full/);
    expect(await lib.importPackage(new File(['{}'], 'a.json'))).toMatchObject({ ok: false, message: expect.stringMatching(/full/) });
    const r = await lib.importCastFromStory(story(newCharacter({ name: 'Mara' }), newCharacter({ name: 'Nº 3', notes: 'Told by the story.' })), image);
    expect(r).toMatchObject({ imported: 0, updated: 1, notes: [expect.stringMatching(/full.*Mara/)] });
    await lib.upsert({ ...lib.getSnapshot().characters[0]!, role: 'Edited' });
    expect(lib.getSnapshot().characters).toHaveLength(MAX_LIBRARY_CHARACTERS);
  });

  it('keeps two different characters with one name apart, and never adds the same one twice', async () => {
    const lib = device();
    await lib.enableLocalMode();
    const elf = newCharacter({ name: 'Alice', role: 'Main character', notes: 'An elf who guards the gate.', portrait: 'p1' });
    const pirate = newCharacter({ name: 'Alice', role: 'Main character', notes: 'A pirate captain.', portrait: 'p2' });
    await lib.importCastFromStory(story(elf), image);
    const second = await lib.importCastFromStory(story(pirate), image);
    expect(second.notes.join()).toContain('Alice (2)');
    // The editor shows the description, so this is where an imported one belongs.
    const both = ['Alice (2): A pirate captain.', 'Alice: An elf who guards the gate.'];
    expect(shown(lib)).toEqual(both);
    expect(new Set(lib.getSnapshot().characters.map((c) => c.cover)).size).toBe(2);
    for (const c of [elf, pirate]) expect(await lib.importCastFromStory(story(c), image)).toEqual({ imported: 0, updated: 0, notes: [] });

    const pkg = lib.exportPackage(lib.getSnapshot().characters.find((c) => c.name === 'Alice')!.id)!;
    expect(await lib.importPackage(new File([pkg.blob], pkg.name))).toMatchObject({ ok: true, character: { name: 'Alice (3)' }, notes: [expect.stringMatching(/another Alice/)] });
    expect(lib.getSnapshot().characters).toHaveLength(3);
  });

  it('says what a file is when it holds no SillyNexus character', async () => {
    const lib = device();
    await lib.enableLocalMode();
    const card = JSON.stringify({ spec: 'chara_card_v2', data: { name: 'Sera', first_mes: 'Hi', description: 'x' } });
    const text = new TextEncoder().encode(`chara\0${btoa(card)}`);
    const chunk = new Uint8Array(12 + text.length);
    new DataView(chunk.buffer).setUint32(0, text.length);
    chunk.set(new TextEncoder().encode('tEXt'), 4);
    chunk.set(text, 8);
    const files: Array<[BlobPart, RegExp]> = [
      [new Uint8Array([...TINY_PNG.slice(0, 33), ...chunk, ...TINY_PNG.slice(33)]), /character card.*Import stories…/],
      [TINY_PNG, /picture/],
      [card, /character card.*Import stories…/],
      ['{"entries":{"0":{"key":["gate"],"content":"Iron."}}}', /lorebook/],
      ['{"user_name":"You","character_name":"Sera"}\n{"name":"Sera","is_user":false,"mes":"Hi"}', /SillyTavern chat/],
      ['{"format":"sillynexus.story","version":3,"story":{}}', /story, not a character/],
      ['PK\x03\x04 not really a ZIP', /ZIP cannot be read/],
      ['not JSON', /not a SillyNexus character/],
    ];
    for (const [body, says] of files) {
      const r = await lib.importPackage(new File([body], 'file'));
      expect(r.ok ? 'imported' : r.message).toMatch(says);
    }
    expect(lib.getSnapshot().characters).toEqual([]);
  });
});
