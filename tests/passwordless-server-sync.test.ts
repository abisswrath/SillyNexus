import { afterEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { CLIENT_FORMAT, CLIENT_HEADER } from '../src/api.ts';
import { resolveConfig } from '../server/auth.ts';
import { createRemoteControl, type RemoteDeps } from '../server/remote.ts';
import { isLocalModelEndpoint } from '../src/core/endpoint.ts';
import { createLocalStoryController, createMemoryLocalStoryBackend, type PlainStoryRemote } from '../src/core/localStories.ts';
import { createVaultController } from '../src/core/vaultController.ts';
import { createMemoryBackend, createVaultStore } from '../src/core/vaultStore.ts';
import { initialProtectionMode } from '../src/components/ProtectionChoice.tsx';
import { executeCustomFunction, customToolSchemas } from '../src/core/mechanics/custom.ts';
import { defaultMechanics } from '../src/core/mechanics/index.ts';
import { executeCalls } from '../src/core/mechanics/execute.ts';
import { applyDraftBatchEdits } from '../src/core/storyArchitect.ts';
import { DEFAULT_PLAY_STYLE } from '../src/core/playStyle.ts';
import { hydrateStory } from '../src/core/storage.ts';
import { createSampleStory } from './fixtures.ts';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const servers: Server[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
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

describe('before deleting a story because this device has it', () => {
  it('notices turns played elsewhere, and refuses when the server cannot tell', async () => {
    const { base } = await startTestApp();
    const device = async () => {
      const c = createLocalStoryController({ backend: createMemoryLocalStoryBackend(), remote: remoteClient(base), saveDelayMs: 1 });
      await c.start();
      c.setRemote(true);
      await c.sync();
      return c;
    };
    const pc = await device();
    const story = createSampleStory();
    expect((await pc.create(story, [], false)).ok).toBe(true);
    const first = await pc.confirmSynced(story.id);
    expect(first.ok).toBe(true);

    const phone = await device();
    await phone.open(story.id);
    const open = phone.getSnapshot().open!;
    phone.update(open.epoch, { ...open.story, title: 'Played on the phone', updatedAt: Date.now() + 1000 });
    expect((await phone.confirmSynced(story.id)).ok).toBe(true);
    // The computer catches up first, so its date changes and nothing is decided on the old copy.
    const second = await pc.confirmSynced(story.id);
    expect(second.ok && first.ok && second.value > first.value).toBe(true);
    expect(pc.getSnapshot().stories[0]!.title).toBe('Played on the phone');

    pc.setRemote(false);
    expect(await pc.confirmSynced(story.id)).toMatchObject({ ok: false });
    const alone = { ...createSampleStory(), id: 's_alone' };
    await pc.create(alone, [], false);
    expect((await pc.confirmSynced('s_alone')).ok).toBe(true);
  });
});

describe('pages left open across an update', () => {
  it('cannot read a stored story, so they cannot save it back without its playthroughs', async () => {
    const { base } = await startTestApp({ requireCurrentClient: true });
    const old = remoteClient(base);
    const story = createSampleStory();
    expect((await old.putPlainStory(story.id, story)).ok).toBe(true);
    expect(await old.getPlainStory(story.id)).toMatchObject({ ok: false, status: 426 });
    expect((await old.listPlainStories()).ok).toBe(true);
    const now = await fetch(`${base}/api/plain-stories/${story.id}`, { headers: { origin: base, [CLIENT_HEADER]: CLIENT_FORMAT } });
    expect(now.status).toBe(200);
    const sealed = await fetch(`${base}/api/library/${story.id}`, { headers: { origin: base } });
    expect(sealed.status).toBe(426);
  });
});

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
    // This portrait was lost on the device. The story and its other artwork must still reach the server.
    story.cast[0]!.portrait = 'd'.repeat(32);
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
    expect(await devB.readForMigration(story.id)).toMatchObject({ ok: false });
    expect(await devB.exportReadable(story.id)).toMatchObject({ ok: true });
    const migB = await devB.readForMigration(story.id, true);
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

    // Malformed plain-characters payload without mediaIndex array is rejected with 400 instead of wiping sprites
    const badPut = await fetch(`${base}/api/plain-characters`, {
      method: 'PUT',
      headers: { origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ characters: [], updatedAt: 99999 }),
    });
    expect(badPut.status).toBe(400);
  });

  it('covers Astra Max regression fixes: custom function receipt persistence, distinct reason dedup, NPC rename row match, dice=off guard, Architect storeId remap & codex merge, tombstone 409, and remote admin auth separation', async () => {
    // 1. Custom function receipts survive hydrateStory reload & distinct `reason` params do not collide
    const m = defaultMechanics();
    m.settings.enabled = true;
    m.settings.functions = true;
    m.settings.dice = 'dm';
    m.sheets.push({
      id: 'sh_npc1', name: 'Elena', aliases: [], kind: 'npc', castId: null, status: 'active',
      stats: [], items: [], abilities: [], conditions: [], notes: '', rev: 1, createdBy: 'player', createdAt: 1, updatedAt: 1,
    });
    m.customStores = [
      { id: 'cs_notes', name: 'Clues', kind: 'text', description: 'Clues', includeInContext: true, text: '', rev: 1 },
      {
        id: 'cs_rel', name: 'Relationships', kind: 'character_table', description: 'Affinity', includeInContext: true,
        columns: [{ name: 'Name', type: 'text' }, { name: 'Affinity', type: 'gauge', min: -100, max: 100 }],
        keyColumn: 'Name', rows: [], rev: 1,
      },
    ];
    m.customFunctions = [
      {
        id: 'cf_note', name: 'record_clue', description: 'Record clue', enabled: true,
        parameters: [{ name: 'reason', type: 'string', description: 'Reason', required: true }],
        actions: [{ kind: 'text_append', storeId: 'cs_notes', value: '- {{reason}}' }],
      },
      {
        id: 'cf_rel', name: 'bump_affinity', description: 'Bump affinity', enabled: true,
        parameters: [{ name: 'who', type: 'string', description: 'Who', required: true }, { name: 'delta', type: 'integer', description: 'Delta', required: true }],
        actions: [{ kind: 'char_table_add', storeId: 'cs_rel', sheet: '{{who}}', field: 'Affinity', value: '{{delta}}' }],
      },
      {
        id: 'cf_roll', name: 'stealth_roll', description: 'Stealth', enabled: true,
        parameters: [],
        actions: [{ kind: 'roll_dice', note: 'Stealth', value: '1d20', target: '10' }],
      },
    ];
    const exec1 = executeCalls(m, [
      { id: 'c1', type: 'function', function: { name: 'record_clue', arguments: JSON.stringify({ reason: 'Found brass key' }) } },
      { id: 'c2', type: 'function', function: { name: 'record_clue', arguments: JSON.stringify({ reason: 'Saw hooded figure' }) } },
    ], { round: 1, settings: m.settings, receipts: [], cast: [] });
    expect(exec1.receipts[0]?.ok).toBe(true);
    expect(exec1.receipts[1]?.ok).toBe(true); // Distinct `reason` is NOT deduplicated!
    expect(exec1.mechanics.customStores?.[0]?.text).toContain('Found brass key');
    expect(exec1.mechanics.customStores?.[0]?.text).toContain('Saw hooded figure');

    const s = createSampleStory(true);
    s.mechanics = exec1.mechanics;
    s.turns.push({
      id: 't_custom1', kind: 'action', source: 'api', input: 'Search desk', narration: 'You find a brass key.',
      reasoning: null, toolEvents: [], exchange: [], rounds: [], usage: null, model: null,
      createdAt: 1, snapshot: null, prefixHash: null, firstDiff: null, receipts: exec1.receipts,
    });
    const reopened = hydrateStory(JSON.parse(JSON.stringify(s)))!;
    const lastTurn = reopened.turns[reopened.turns.length - 1];
    expect(lastTurn?.receipts).toHaveLength(2);
    expect(lastTurn?.receipts?.[0]?.tool).toBe('record_clue');
    expect(lastTurn?.receipts?.[0]?.changes?.[0]?.sheetId).toBe('cs_notes');

    // 2. Character table row updates cleanly by sheetId even after NPC rename
    executeCustomFunction(exec1.mechanics, m.customFunctions![1]!, { who: 'Elena', delta: 5 }, { now: 2 });
    exec1.mechanics.sheets[0]!.name = 'Lady Elena';
    executeCustomFunction(exec1.mechanics, m.customFunctions![1]!, { who: 'Lady Elena', delta: 2 }, { now: 3 });
    expect(exec1.mechanics.customStores?.[1]?.rows).toHaveLength(1);
    expect(exec1.mechanics.customStores?.[1]?.rows?.[0]?.cells.Affinity).toBe(7);
    expect(exec1.mechanics.customStores?.[1]?.rows?.[0]?.cells.Name).toBe('Lady Elena');

    // 3. dice === 'off' withholds and rejects roll-bearing custom functions
    expect(customToolSchemas(m.customFunctions, { allowDice: false }).some((t) => t.function.name === 'stealth_roll')).toBe(false);
    const mNoDice = structuredClone(exec1.mechanics);
    mNoDice.settings.dice = 'off';
    expect(() => executeCustomFunction(mNoDice, m.customFunctions![2]!, {}, { now: 4 })).toThrow(/disabled/i);

    // 4. Architect applyDraftBatchEdits remaps storeId aliases, accepts top-level core fields & JSON-Schema parameters, and preserves codex keywords/pinned
    const baseDraft = {
      title: 'Test', premise: 'Premise', narratorPrompt: '', scenery: 'harbor' as const, time: 'dusk' as const,
      playStyle: DEFAULT_PLAY_STYLE, mechanicsPack: 'none' as const,
      cast: [{ name: 'Hero', role: 'Lead', appearance: '', personality: '', notes: '', isPlayer: true, hue: 100 }],
      codex: [{ title: 'Relic', category: 'item' as const, description: 'Old relic', content: 'v1', pinned: true, keywords: ['relic', 'shard'] }],
      openings: [{ title: 'Opening 1', narration: 'Start.' }],
      artPrompts: { cover: '', backgrounds: [], foregrounds: [] },
    };
    const edited = applyDraftBatchEdits(baseDraft, {
      title: 'Lantern of Ash',
      codex: [{ title: 'Relic', content: 'v2 updated' }],
      customMechanics: {
        customStores: [{ id: 'clues', name: 'Clues', kind: 'text', text: '' }],
        customFunctions: [{
          name: 'add_clue', description: 'Add clue',
          parameters: { type: 'object', required: ['txt'], properties: { txt: { type: 'string', description: 'Clue text' } } },
          actions: [{ kind: 'text_append', storeId: 'clues', value: '{{txt}}' }],
        }],
      },
    });
    expect(edited.next.title).toBe('Lantern of Ash');
    expect(edited.next.codex[0]?.pinned).toBe(true);
    expect(edited.next.codex[0]?.keywords).toEqual(['relic', 'shard']);
    const storeId = edited.next.customMechanics?.customStores?.[0]?.id;
    expect(storeId).toMatch(/^cs_/);
    expect(edited.next.customMechanics?.customFunctions?.[0]?.parameters).toEqual([
      { name: 'txt', type: 'string', description: 'Clue text', required: true },
    ]);
    expect(edited.next.customMechanics?.customFunctions?.[0]?.actions[0]?.storeId).toBe(storeId);

    // 5. Server remote refuses clearPassphrase when noAuth:false on exposed host, and proxied noAuth request cannot administer /api/remote
    const saved: Record<string, string | undefined> = {};
    const rc = createRemoteControl({
      appPort: 5173, bindHost: '0.0.0.0', manualHosts: [], running: { lanPort: null, tailscaleHost: null },
      passphraseSet: true, noAuth: false, launcher: false, lanCertAddresses: [], lanFingerprint: null,
      tailscale: null, persist: async (n, v) => { saved[n] = v; }, envOverrides: [], restart: () => {}, addresses: () => ['192.168.1.20'],
    });
    expect(await rc.apply({ clearPassphrase: true, noAuth: false })).toMatchObject({ ok: false });

    const { base } = await startTestApp({ noAuth: true, remote: rc });
    const proxiedRemote = await fetch(`${base}/api/remote`, { headers: { origin: base, 'x-forwarded-for': '100.64.0.9' } });
    expect(proxiedRemote.status).toBe(403);

    // 6. Plain-story tombstone rejects older stale PUT with 409 instead of resurrecting deleted story
    const st = { ...createSampleStory(false), id: 's_tomb_test', updatedAt: 1000 };
    expect((await fetch(`${base}/api/plain-stories/s_tomb_test`, {
      method: 'PUT', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ story: st }),
    })).status).toBe(200);
    expect((await fetch(`${base}/api/plain-stories/s_tomb_test`, { method: 'DELETE', headers: { origin: base } })).status).toBe(200);
    const resurrect = await fetch(`${base}/api/plain-stories/s_tomb_test`, {
      method: 'PUT', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ story: st }),
    });
    expect(resurrect.status).toBe(409);
  });
});
