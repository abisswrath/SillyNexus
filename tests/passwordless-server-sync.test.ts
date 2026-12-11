import { afterEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { resolveConfig } from '../server/auth.ts';
import { createRemoteControl, type RemoteDeps } from '../server/remote.ts';
import { isLocalModelEndpoint } from '../src/core/endpoint.ts';
import { createLocalStoryController, createMemoryLocalStoryBackend, type PlainStoryRemote } from '../src/core/localStories.ts';
import { createVaultController } from '../src/core/vaultController.ts';
import { createMemoryBackend, createVaultStore } from '../src/core/vaultStore.ts';
import { initialProtectionMode } from '../src/components/ProtectionChoice.tsx';
import { createSampleStory } from './fixtures.ts';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const servers: Server[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); }
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function startTestApp(opts: Parameters<typeof createApp>[0] = {}): Promise<{ base: string; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'sn-plain-'));
  dirs.push(dir);
  const app = createApp({ dataDir: dir, ...opts });
  servers.push(app);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  return { base: `http://127.0.0.1:${(app.address() as AddressInfo).port}`, dir };
}

function remoteClient(base: string): PlainStoryRemote {
  const h = { origin: base };
  return {
    async listPlainStories() {
      const r = await fetch(`${base}/api/plain-stories`, { headers: h });
      const j = await r.json() as { stories?: []; deleted?: [] };
      return r.ok ? { ok: true, stories: j.stories ?? [], deleted: j.deleted ?? [] } : { ok: false, status: r.status, message: 'err' };
    },
    async getPlainStory(id) {
      const r = await fetch(`${base}/api/plain-stories/${encodeURIComponent(id)}`, { headers: h });
      const j = await r.json() as { story?: unknown };
      return r.ok ? { ok: true, story: j.story } : { ok: false, status: r.status, message: 'err' };
    },
    async putPlainStory(id, story, force) {
      const r = await fetch(`${base}/api/plain-stories/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { ...h, 'content-type': 'application/json' },
        body: JSON.stringify({ story, ...(force ? { force: true } : {}) }),
      });
      const j = await r.json() as { updatedAt?: number };
      return r.ok ? { ok: true, updatedAt: j.updatedAt ?? Date.now() } : { ok: false, status: r.status, message: 'err' };
    },
    async deletePlainStory(id) {
      const r = await fetch(`${base}/api/plain-stories/${encodeURIComponent(id)}`, { method: 'DELETE', headers: h });
      return r.ok ? { ok: true } : { ok: false, status: r.status, message: 'err' };
    },
    async missingPlainMedia(storyId, ids) {
      const r = await fetch(`${base}/api/plain-stories/${encodeURIComponent(storyId)}/media/missing`, {
        method: 'POST',
        headers: { ...h, 'content-type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      const j = await r.json() as { missing?: string[] };
      return r.ok ? { ok: true, missing: j.missing ?? [] } : { ok: false, status: r.status };
    },
    async putPlainMedia(storyId, mediaId, type, bytes) {
      const r = await fetch(`${base}/api/plain-stories/${encodeURIComponent(storyId)}/media/${encodeURIComponent(mediaId)}`, {
        method: 'PUT',
        headers: { ...h, 'content-type': type },
        body: bytes as BodyInit,
      });
      return r.ok;
    },
    async getPlainMedia(storyId, mediaId) {
      const r = await fetch(`${base}/api/plain-stories/${encodeURIComponent(storyId)}/media/${encodeURIComponent(mediaId)}`, { headers: h });
      if (!r.ok) return null;
      return { type: r.headers.get('content-type') || 'image/png', bytes: new Uint8Array(await r.arrayBuffer()) };
    },
  };
}

describe('passwordless server hosting & multi-device plain sync (v0.8.0)', () => {
  it('allows remote LAN/Tailscale hosting without a passphrase when SILLYNEXUS_NO_AUTH=on, and lets users clear an existing passphrase', async () => {
    const env = (v: Record<string, string>) => (n: string) => v[n];
    // Without SILLYNEXUS_NO_AUTH, remote config without passphrase still fails closed
    expect(() => resolveConfig(env({ SILLYNEXUS_LAN: 'on' }))).toThrow(/requires SILLYNEXUS_PASSPHRASE/);
    // With SILLYNEXUS_NO_AUTH=on, LAN & Tailscale start cleanly with no login password
    const cfg = resolveConfig(env({ SILLYNEXUS_LAN: 'on', SILLYNEXUS_TAILSCALE_HOST: 'pc.tail.ts.net', SILLYNEXUS_NO_AUTH: 'on' }));
    expect(cfg).toMatchObject({ lanPort: 5443, tailscaleHost: 'pc.tail.ts.net', passphrase: undefined, noAuth: true, remote: true });

    // RemoteControl accepts noAuth: true for LAN and supports clearing an existing passphrase
    const saved: Record<string, string | undefined> = {};
    const d: RemoteDeps = {
      appPort: 5173, bindHost: '127.0.0.1', manualHosts: [], running: { lanPort: 5443, tailscaleHost: null },
      passphraseSet: true, noAuth: false, launcher: false, lanCertAddresses: ['192.168.1.20'], lanFingerprint: null,
      tailscale: null, persist: async (n, v) => { saved[n] = v; }, envOverrides: [], restart: () => {}, addresses: () => ['192.168.1.20'],
    };
    const rc = createRemoteControl(d);
    const cleared = await rc.apply({ lan: true, clearPassphrase: true, noAuth: true });
    expect(cleared).toEqual({ ok: true, restarting: false, tailscaleUrl: null });
    expect(saved.SILLYNEXUS_PASSPHRASE).toBeUndefined();
    expect(saved.SILLYNEXUS_NO_AUTH).toBe('on');
    expect(saved.SILLYNEXUS_LAN).toBe('on');
  });

  it('syncs passwordless stories and their artwork across two independent devices via /api/plain-stories and respects deletions', async () => {
    const { base } = await startTestApp({ noAuth: true });
    const remote = remoteClient(base);
    const mediaId = 'a'.repeat(32);

    // Device A creates a passwordless story with cover artwork
    const devA = createLocalStoryController({ backend: createMemoryLocalStoryBackend(), remote, saveDelayMs: 10 });
    devA.setRemote(true);
    await devA.start();
    const story = { ...createSampleStory(false), title: 'Harbor Dawn', cover: mediaId, updatedAt: Date.now() };
    const created = await devA.create(story, [{ id: mediaId, type: 'image/png', bytes: new Uint8Array(TINY_PNG) }], false);
    expect(created.ok).toBe(true);
    expect(devA.getSnapshot().stories[0]).toMatchObject({ title: 'Harbor Dawn', stored: 'both' });

    // Device B (fresh browser) starts and syncs -> pulls the story AND its cover image automatically
    const devB = createLocalStoryController({ backend: createMemoryLocalStoryBackend(), remote, saveDelayMs: 10 });
    devB.setRemote(true);
    await devB.start();
    await devB.sync();
    expect(devB.getSnapshot().stories).toHaveLength(1);
    expect(devB.getSnapshot().stories[0]).toMatchObject({ id: story.id, title: 'Harbor Dawn', stored: 'both' });
    const openedB = await devB.open(story.id);
    expect(openedB.ok).toBe(true);
    expect(devB.getSnapshot().open?.story.title).toBe('Harbor Dawn');
    const migB = await devB.readForMigration(story.id);
    expect(migB.ok && migB.value.media.length).toBe(1);
    expect(migB.ok && migB.value.media[0]?.id).toBe(mediaId);
    await devB.close();

    // Device B deletes the story -> tombstone propagates to Device A on next sync
    await devB.remove(story.id);
    await devA.sync();
    expect(devA.getSnapshot().stories).toHaveLength(0);
  });

  it('migrates an encrypted vault story with its artwork to passwordless synced storage via exportForMigration', async () => {
    const { base } = await startTestApp();
    const remote = remoteClient(base);
    const mediaId = 'b'.repeat(32);

    const vault = createVaultController({ store: createVaultStore(createMemoryBackend()) });
    await vault.start();
    const s = { ...createSampleStory(false), title: 'Locked Citadel', cover: mediaId };
    const created = await vault.create({
      story: s,
      media: [{ id: mediaId, type: 'image/png', bytes: new Uint8Array(TINY_PNG) }],
      password: 'vault-migration-password-2026',
      recovery: false,
      open: false,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const exported = await vault.exportForMigration(created.value.id, 'vault-migration-password-2026');
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.value.story.title).toBe('Locked Citadel');
    expect(exported.value.media).toHaveLength(1);
    expect(exported.value.media[0]?.id).toBe(exported.value.story.cover);
    expect(Buffer.from(exported.value.media[0]!.bytes)).toEqual(TINY_PNG);

    const plain = createLocalStoryController({ backend: createMemoryLocalStoryBackend(), remote });
    plain.setRemote(true);
    await plain.start();
    const moved = await plain.create(exported.value.story, exported.value.media, false);
    expect(moved.ok).toBe(true);
    await vault.remove(created.value.id);
    expect(vault.getSnapshot().library).toHaveLength(0);
    expect(plain.getSnapshot().stories[0]).toMatchObject({ title: 'Locked Citadel', stored: 'both' });
  });

  it('defaults protection mode to passwordless unless encryptByDefault or unlocked Master Vault is active, and detects local model endpoints', () => {
    expect(initialProtectionMode(false, false)).toBe('local');
    expect(initialProtectionMode(false, true)).toBe('password');
    expect(initialProtectionMode(true, false)).toBe('master');

    expect(isLocalModelEndpoint('http://localhost:11434/v1')).toBe(true);
    expect(isLocalModelEndpoint('http://127.0.0.1:1234/v1')).toBe(true);
    expect(isLocalModelEndpoint('https://192.168.1.50:8080/v1')).toBe(true);
    expect(isLocalModelEndpoint('https://ollama.local/v1')).toBe(true);
    expect(isLocalModelEndpoint('https://api.nano-gpt.com/api/v1')).toBe(false);
    expect(isLocalModelEndpoint('https://openrouter.ai/api/v1')).toBe(false);
  });

  it('stores and serves passwordless characters and sprites via /api/plain-characters', async () => {
    const { base } = await startTestApp();
    const mid = 'c'.repeat(32);
    const putImg = await fetch(`${base}/api/plain-characters/media/${mid}`, {
      method: 'PUT',
      headers: { origin: base, 'content-type': 'image/png' },
      body: TINY_PNG,
    });
    expect(putImg.status).toBe(200);
    const putData = await fetch(`${base}/api/plain-characters`, {
      method: 'PUT',
      headers: { origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ characters: [{ id: 'ch_1', name: 'Rowan' }], mediaIndex: [{ id: mid, type: 'image/png' }], updatedAt: 12345 }),
    });
    expect(putData.status).toBe(200);
    const got = await (await fetch(`${base}/api/plain-characters`, { headers: { origin: base } })).json() as { ok: boolean; data: { characters: Array<{ name: string }>; updatedAt: number } };
    expect(got.ok).toBe(true);
    expect(got.data.characters[0]?.name).toBe('Rowan');
    const imgRes = await fetch(`${base}/api/plain-characters/media/${mid}`, { headers: { origin: base } });
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/png');
  });
});
